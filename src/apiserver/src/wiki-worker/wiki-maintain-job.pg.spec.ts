/**
 * The server-executed maintenance run (contracts/wiki.contract.json `jobs.kindRuns.maintain`,
 * `maintenance.job.server`; design §5 and §8, P8), against a real PostgreSQL and a System model played by a
 * local Node http server — the same harness the verify and docs jobs' specs use, with the space's runner
 * played by a poll that settles the `wiki_repo_op` rows the run enqueues:
 *
 *   1. a whole run: the dossiers read, one extract request per dossier through the queue, the entries checked
 *      against their lines and the snapshot (an off-topic case, a foreign anchor, a principle and a quote the
 *      retry corrects), the batches dry-run and proposed with origin maintenance under the run's wiki job,
 *      the cursor advanced past the sessions whose ops were recorded, the run's own ops verified, the anchors
 *      re-checked through a repository operation, no document written without a confirmed plan, the report
 *      with its token spend, and the articles job a successful run owes queued behind it;
 *   2. a run made while the space was catching up skips the documents and the plan proposal whole, and owes
 *      no articles job;
 *   3. the breaker: with a space holding the floor of active entries and two pages of dossiers, the second
 *      page's ops are held back and the cursor stops where that page starts;
 *   4. failure: a repository operation the runner never answers is the platform's — the job goes back to
 *      queued and nothing is counted against the space. A refusal of the run's own ends it failed, counts it
 *      and fails the job as content;
 *   5. the anchors step: a page of two entries whose anchors collide on the per-entry index is checked as
 *      one repository operation, and each entry records only its own checks — a symbol without a baseline
 *      adopts its own region, never a page-mate's (the canary incident: per-entry indexes mapped back
 *      through one Map overwrote each other, and entries took the last entry's verdict for their index);
 *   6. an anchor verdict whose echo names another anchor than the one at its index fails the run as
 *      content: the run refuses to lay a verdict on a guess;
 *   7. the documents step with a confirmed plan: it reads the plan through its read, where a section's projects are
 *      { id, title }, and the section's material is found by the project's id (2026-10-09: 22P02, nothing written);
 *   8. a worker that stops while the documents step waits for a read: the job is handed back (design §5.4) — the
 *      run not settled, no REPO_OP_FAILED, no read asked again, nothing counted, and the health line still reads the
 *      run under way with no failure — and the next worker takes it over;
 *   9. the plan proposal (2026-10-09, run 28ea4f5c): a new design document's sections named as the proposal prompt
 *      lists them, `##` and all, are found in the document as the runner finds them, and the proposal is stored;
 *  10. the anchors' batch (2026-10-10): a page is `listEntriesMax` entries — the most one `anchors` repository
 *      operation carries, four times what the default page sent — so 400 entries are two operations and not
 *      eight, each inside `RepoOps.operationBytes`; and
 *  11. a page of 201 entries: every entry keeps its own check across the page boundary and the report-sized
 *      writes a page this size is recorded in, and the page's tail entry is written like the rest;
 *  12. a second run on the commit an earlier run checked (2026-10-10, `anchorRules.verify.skip`): the same space
 *      run again on the same snapshot sends the runner no anchor at all, writes nothing, and reports the entries
 *      it left alone under `skipped` — the replay after a REPO_OP_WAIT, which used to re-check all ~7,700 anchors;
 *  13. a snapshot that moved, and does not reach the commit the checks were made on, re-checks every entry, and its
 *      checks carry the commit that just moved;
 *  14. a mixed page: only the entries that still owe a check at this commit go out — one checked here, one
 *      unchecked, one that names its own baseline (a Re-confirm's shape, which no rule can prove holds), one whose
 *      check adopted its region;
 *  15. a symbol whose baseline the owner's Re-confirm moved is re-checked, though its check stands on this commit;
 *  15a. a check nothing has moved since owes nothing either (2026-10-10, `anchorRules.verify.skip`, P10's rounds re-checked
 *      all ~11,600 anchors once main moved, every one of them unchanged): a path checked on an earlier commit the
 *      snapshot reaches is checked again when the diff since names it, or a file under it, as anything but a
 *      modification — an A, a D, a T, either side of an R, a C's new side — and left alone, unwritten, when it only
 *      modifies it; a path found missing is checked again; a symbol on any change to its file, and always when it
 *      names its own baseline or was re-confirmed; a commit found verified is left alone while the snapshot reaches it,
 *      and one found missing or no longer reached is checked again; the diffs go to the `anchorDiffsMax` commits most
 *      anchors were checked at, one at a time, and what is checked at any other is checked again; the entries that
 *      still owe a check go out together whichever page they were read on; and a diff the runner could not make
 *      vouches for nothing.
 *  16. the documents step's comparison by commit (2026-10-10, P10's rounds f098cd24 and 54755b7b: ~107 single-file
 *      reads a round, one at a time): eleven written sections on three commits whose files the diffs name, around
 *      them a commit the snapshot does not reach, an empty diff, the head and a section with no file, a file deleted
 *      and one renamed — the same sections are written again and the same paths withdrawn as the reads section by
 *      section gave (the rename by its old path since 18), one `diff` a commit, and the files are read with one
 *      `read` a commit and one at the head instead of one a section at each end, each operation asked once the one
 *      before it has settled;
 *  17. a commit whose files are more than `RepoOps.operationBytes` is read in the fewest operations that limit
 *      allows, at the commit and at the head alike;
 *  18. a rename and a deletion as the runner's comparison takes them (2026-10-10, `wikiGitChanges`), on the repository
 *      of wiki_maintain_docs_test.go's TestWikiMaintainWritesOnlyTheSectionsItsEntriesAndOriginMainTouched: a section
 *      citing only a renamed file's old path, and one citing only a deleted file, are the repository's — each file read
 *      at the section's commit, where it still is — and the rename is withdrawn by its old path, `to` where it went;
 *  19. a rename that changed the file as well, and a deleted file no sentence cites: the sections citing either end of
 *      the rename and the one citing the deleted file are written again, and the old path is withdrawn, the new not;
 *  20. a run's tokens are its own requests, each once (P10 round 93: the documents step's calls were counted twice,
 *      once as each was asked and again from the build's summary): the run's and the documents step's;
 *  21. a worker stopped mid-run hands the run back, and the report the replay ends with is the whole run's (contract
 *      `jobs.carry`): stopped in the documents step, the dossiers the run read, the ops it recorded, the verdicts and
 *      the anchor checks before the stop are counted with the sections written after it — exactly what the same run
 *      reports when nothing stops it; stopped between the run's own verdicts, the replay verifies the run's own ops the
 *      stop left waiting — its job's, though it recorded none of them itself (`maintenance.job.server.verify`) — and
 *      the report is the straight run's, every verdict once; stopped on the call of an op whose neighbours the run's
 *      verdicts then made live, the replay's question is another, and the second pass asks it under the op's retry
 *      unit; stopped between two anchors operations, every entry is counted checked once, none of the first
 *      operation's as skipped;
 *  22. the second verification pass (2026-10-10): an op whose first answer is no verdict is asked again under a unit of
 *      its own, `<opId>#retry`, its prompt the first one with why that answer was not taken, as the runner's second
 *      pass words it — where the second pass used to ask under the first pass's unit, which the queue refused as asked
 *      before with another call, so it never reached the model;
 *  23. what an ended run left waiting (2026-10-11, `maintenance.job.server.verify`, `reviewModes.verification.adoption`): the
 *      ops a run's two passes left without a verdict are adopted by the space's next run, which records their verdicts and
 *      counts them adopted — where the adoption took ended sessions' ops alone, and no later run took them up;
 *  24. an ended session's op the server's run adopts gets its verdict, reported as adopted — where the writer looked for it
 *      among the job's own ops and refused it 404;
 *  25. one adoption list, oldest first, whoever proposed each op — ended sessions and runs that succeeded, failed or were
 *      cancelled — and at most `adoptOpsMax` a run, the newest left for the next;
 *  26. another space's ended run's ops, and those of a run of the space that has not ended (put back for a retry, parked on
 *      a repository operation), are never asked about; and
 *  27. the writer records an adopted verdict for an ended run's op from the space's maintenance run alone: a session, the run
 *      that proposed it, another space's run, a job of another kind, the space's run reporting it as its own, and the space's
 *      run while the proposer has not ended (queued, running, waiting) are each answered 404.
 *  28. the pages of one run (2026-10-11, P10 round 93: the canary's runs 6e6feff0 and 7cf172e3 read 31 dossiers for 18 sessions
 *      and 30 sessions for 20): a session whose own facts cross the stop a page ends on is handed out by the next page too, and
 *      the run extracts it once — four pages hand 16 dossiers out for 14 sessions, the report counts the 14 of each it extracted,
 *      its 14 calls are its 14 requests, and the cursor stops where the window does; and
 *  29. a record that arrives between two page reads is read with its session — the run asks about it once, with the newest read,
 *      where the two differing asks used to be refused as asked before with another call and fail the whole run — and the fact
 *      that read commits waits past the cursor, for the next run.
 *  30. an anchor check whose write takes seconds (2026-10-16 and 2026-10-17, the canary's runs 6e62f826 and 34cadf93: a
 *      statement of one entry's transaction ran past Prisma's 5 s, the `wikiEntry.findFirst` after it found the transaction
 *      expired — P2028, 6674 and 6002 ms — and each run failed as content): an UPDATE held six seconds is recorded inside
 *      the changeset's budget the transaction has now; one held past that budget is P2028, which is the platform's — the job
 *      is queued again, the run not ended, nothing counted — and the replay checks only the entries the timeout left
 *      unchecked.
 *  31. a backfill (contract `maintenance.job.server.backfill`, docs/wiki-memory-claims-design.md §5): a job over named sessions
 *      moves no cursor, writes no document, queues no articles, records no dossier and asks no extraction; a note named as what a
 *      session claimed brings the entries citing it to its op's neighbours, and a duplicate verdict gives such an old entry the
 *      new sources; what the breaker holds back is named, since no cursor stops; a failed one counts against nothing; and a
 *      session that gets new records afterwards is read by the next ordinary run, whose notes pass goes the way of a duplicate;
 *      its end makes the round a due space owes, ahead of the next batch; and a worker stopped between its verdicts hands it
 *      back, and the replay records nothing twice.
 *  32. a replay after the lease ran out (2026-11-06, the orbit space's runs of 09:24 and 10:27, `maintenance.job.server.replay`):
 *      the first attempt asked about every session and recorded their ops, and stalled before its advance; meanwhile a session
 *      got records (the extraction's case) or a second memory write (the notes pass's). The replay asks each the question the
 *      first attempt asked, from the case file kept with it (`modelQueue.material`) — where it used to build the question again,
 *      be refused as asked before with a different call, and fail the round (extraction) or leave the notes unanswered — and
 *      the round succeeds with no question asked of the model again, no op written twice, and the session's record naming the
 *      case file the extraction read.
 *  33. a server error the model streams mid-answer in a challenge's investigation (2026-12-17, job 4589d4ec: one triage
 *      request's `{"error": {..., "code": 500}}` failed an 85-minute run as content): once, the request is retried and the run
 *      goes on to its verdict; every time, the run still succeeds and that challenge alone keeps the failure; a 4xx error in the
 *      stream fails the run as content, as before.
 *  34. an answer that falls into a repetition loop (2026-12-18, `maintenance.job.server.loops`) ends its own piece of work and
 *      is not asked again: one session of fourteen yields nothing, is named in the report, and the run goes on and moves the
 *      cursor; three stop the run before anything is recorded, and the next run reads every one again; one challenge, one
 *      spot check and one swept entry end unanswered beside the ones that were answered.
 *
 *     bash scripts/run-pg-spec.sh src/apiserver/src/wiki-worker/wiki-maintain-job.pg.spec.ts
 *
 * Not destructive: it writes only rows under its own account, spaces and sessions, and deletes them
 * afterwards.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { after, afterEach, test } from 'node:test';

import type { Prisma, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import { buildDossier, loadDossierRecords, wikiClaimsHeldOut, type DossierReader } from '../wiki/wiki-dossier';
import { encodeCursorToken, WikiMaintenance } from '../wiki/wiki-maintenance';
import { finishWikiMaintenanceJob, requestWikiBackfill, runWikiMaintenanceNow, wikiMaintenanceCatchUpOf, wikiMaintenanceRunsToday } from '../wiki/wiki-maintenance-run';
import { cutRunes } from './wiki-import-extract';
import { wikiMaintainPrompt, wikiMaintainTopicsOf } from './wiki-maintain';
import { rebaselinedAnchors } from '../wiki/wiki-anchors';
import { wikiDocsAffected } from '../wiki/wiki-docs-affected';
import { wikiMaintenanceChallenges } from '../wiki/wiki-owner-queue';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import type { PushService } from '../push/push.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { WikiDocs } from '../wiki/wiki-docs';
import { WikiHealth } from '../wiki/wiki-health';
import { WikiPlans } from '../wiki/wiki-plan';
import { WikiRefusalError, WikiService, type WikiPrincipal } from '../wiki/wiki.service';
import { WikiRunReads } from '../wiki/wiki-run-reads';
import { WikiRepoOps, type WikiRepoOpWake } from './wiki-repo-ops';
import { ORBIT_SPACE_TOPICS } from '../test-support/wiki-orbit-space-topics';
import { toUuid, WIKI_ANCHOR_RULES, WIKI_CHALLENGE_TRIAGE, WIKI_DOCS_BUILD_JOB, WIKI_JOB, WIKI_LIMITS, WIKI_MAINTAIN_JOB, WIKI_MAINTENANCE_JOB, WIKI_MODEL_QUEUE, WIKI_REPO_OP_CAPABILITY, WIKI_REPO_OP_FOLDER_CAPABILITY, WIKI_REPO_OP_READ_CAPABILITY, WIKI_REPO_OPS, WIKI_REPO_PROBE } from '@orbit/shared';
import { WikiJobExecutor, WikiJobInfraError, WIKI_JOB_RUNNERS, type WikiJobRunner } from './wiki-job-executor';
import { claimWikiJobs, reclaimExpiredWikiJobs, WIKI_JOB_HANDED_BACK } from './wiki-jobs';
import { WikiModelRequestQueue } from './wiki-model-queue.service';
import { WikiModelStatusProbe } from './wiki-model-status';
import { readWikiSystemModel, type WikiSystemModelConfig } from './wiki-system-model';
import { wikiMaintainJobPrincipal, wikiMaintainJobRunner, type WikiMaintainJobDeps } from './wiki-maintain-job';
import { wikiStoredText } from './wiki-stored-text';
import { wikiVerifyRetrySuffix } from './wiki-verify';
import { wikiVerifyPrincipal } from './wiki-verify-job';
import { appendWikiContext } from '../wiki/wiki-push';
import { recordToolCall } from '../wiki/wiki-tool-call-fixture';

const URL_ = process.env.COORDINATOR_PG_URL;
const skip = !URL_;

const KEY = `sk-spec-${randomUUID()}`;
/** An answer the fake model gives as a stuck model does: the loop of 2026-12-18, and a stream that never ends after it. */
const STUCK = ' Rau'.repeat(500);
const MODEL = 'qwen3-coder-spec';

interface Hit {
  prompt: string;
}

interface FakeModel {
  base: string;
  answer: (hit: Hit) => string;
  /** An error object to stream in place of the answer (`data: {"error": ...}`), or null to answer. */
  fail: (hit: Hit) => Record<string, unknown> | null;
  hits: Hit[];
  /** Waited for before a call is answered: a case holds a call here while it stops the worker. */
  hold: (hit: Hit) => Promise<void>;
  close: () => Promise<void>;
}

async function fakeModel(): Promise<FakeModel> {
  const sockets = new Set<Socket>();
  const hits: Hit[] = [];
  const state = {
    base: '',
    answer: (): string => '[]',
    fail: () => null,
    hits,
    hold: async () => undefined,
    close: async () => undefined,
  } as FakeModel;
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on('end', () => void (async () => {
      if (request.url === '/health') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{}');
        return;
      }
      let prompt = '';
      try {
        const parsed = JSON.parse(body) as { messages?: Array<{ content?: string }> };
        prompt = parsed.messages?.[0]?.content ?? '';
      } catch {
        prompt = '';
      }
      hits.push({ prompt });
      await state.hold({ prompt });
      const event = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
      const write = (what: string) => {
        try {
          response.write(what);
        } catch {
          /* the call was abandoned */
        }
      };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      write(event('message_start', { type: 'message_start', message: { model: MODEL, usage: { input_tokens: 3, output_tokens: 1 } } }));
      const error = state.fail({ prompt });
      if (error) {
        write(`data: ${JSON.stringify({ error })}\n\n`);
        try {
          response.end();
        } catch {
          /* the call was abandoned */
        }
        return;
      }
      const text = state.answer({ prompt });
      write(event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }));
      if (text === STUCK) return;
      write(event('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 12 } }));
      write(event('message_stop', { type: 'message_stop' }));
      try {
        response.end();
      } catch {
        /* the call was abandoned */
      }
    })());
  });
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  state.base = `http://127.0.0.1:${port}`;
  state.close = async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return state;
}

interface Harness {
  sql: Client;
  prisma: PrismaClient;
  model: FakeModel;
  service: WikiService;
  docs: WikiDocs;
  plans: WikiPlans;
  maintenance: WikiMaintenance;
  repoOps: WikiRepoOps;
  ownerId: string;
  /** What `PushService.notifyWikiMemoryWritesQuiet` was asked to send. */
  quiet: Array<Record<string, unknown>>;
}

let harness: Promise<Harness> | undefined;

function boot(): Promise<Harness> {
  harness ??= (async () => {
    assertCoordinatorPgUrlIsIsolated(URL_);
    const sql = new Client({ connectionString: URL_, connectionTimeoutMillis: 5_000 });
    await sql.connect();
    await verifyCoordinatorPgIdentity(sql);
    // No commit of this spec waits for the disk: its cases make thousands of them, one waits 6 to 65 ms on a busy host, and
    // the database is thrown away at the end, no case stopping its server. What a transaction sees or locks is unchanged.
    const { rows: [{ db }] } = await sql.query<{ db: string }>('SELECT quote_ident(current_database()) AS "db"');
    await sql.query(`ALTER DATABASE ${db} SET synchronous_commit = off`);
    await sql.query('SET synchronous_commit = off');
    const prisma = prismaClientFor(URL_ as string);
    const model = await fakeModel();
    const hub = { publishWikiChanged: () => undefined } as unknown as RealtimeService;
    const quiet: Array<Record<string, unknown>> = [];
    const push = {
      notifyWikiVerificationTripped: async () => undefined,
      notifyWikiReviewModeTripped: async () => undefined,
      notifyWikiMaintenanceFailing: async () => undefined,
      notifyWikiMemoryWritesQuiet: async (input: Record<string, unknown>) => {
        quiet.push(input);
      },
    } as unknown as PushService;
    const service = new WikiService(prisma as unknown as PrismaService, hub, push);
    const maintenance = new WikiMaintenance(prisma as unknown as PrismaService, push);
    const docs = new WikiDocs(prisma as unknown as PrismaService, service);
    const plans = new WikiPlans(prisma as unknown as PrismaService, hub);
    const repoOps = new WikiRepoOps(prisma as unknown as PrismaService);
    const ownerId = randomUUID();
    await prisma.user.create({ data: { id: ownerId, email: `wiki-maintain-job-${ownerId}@wiki.invalid`, name: 'maintain job spec', passwordHash: 'x' } });
    return { sql, prisma, model, service, docs, plans, maintenance, repoOps, ownerId, quiet };
  })();
  return harness;
}

after(async () => {
  if (!harness) return;
  const { prisma, sql, model, ownerId } = await harness;
  await prisma.wikiSpace.deleteMany({ where: { ownerId } }).catch(() => undefined);
  await prisma.session.deleteMany({ where: { ownerId } }).catch(() => undefined);
  await prisma.workspace.deleteMany({ where: { ownerId } }).catch(() => undefined);
  await prisma.runner.deleteMany({ where: { ownerId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: ownerId } }).catch(() => undefined);
  await prisma.wikiModelStatus.deleteMany({ where: { id: 1 } }).catch(() => undefined);
  await prisma.$disconnect().catch(() => undefined);
  await sql.end().catch(() => undefined);
  await model.close().catch(() => undefined);
});

function config(h: Harness, concurrency = 2): WikiSystemModelConfig {
  return readWikiSystemModel({
    ORBIT_WIKI_MODEL_BASE_URL: h.model.base,
    ORBIT_WIKI_MODEL_API_KEY: KEY,
    ORBIT_WIKI_MODEL: MODEL,
    ORBIT_WIKI_MODEL_CONCURRENCY: String(concurrency),
  });
}

/** Where the run reads its repository at: the snapshot's commit, its files and what the gates answer from. */
const REPO = {
  sha: 'a'.repeat(40),
  paths: ['src/app.go', 'docs/README.md', 'README.md'],
  commits: [],
  readme: 'App is the spec\'s own service, small enough to read in a minute.',
};

interface Fixture {
  spaceId: string;
  workspaceId: string;
  runnerId: string;
  sessionId: string;
  callId: string;
  jobId: string;
  runId: string;
  /** The position the page's cursor names, which the cursor row's issued position covers. */
  position: { at: Date; kind: string; ref: string };
  token: string;
}

/**
 * One space of the spec's own, with a machine and a checkout behind it, the snapshot the run reads, a
 * settled session record a dossier line may cite, and the run row and job the trigger would have made.
 */
async function fixture(
  h: Harness,
  over: {
    catchUp?: string | null;
    expect?: boolean;
    activeEntries?: number;
    /** The machine reads whole files (`wiki-repo-op-read/v1`), as production's runners do since 0.1.225. */
    wholeFile?: boolean;
    /** The machine's capabilities, when a case names them: `wholeFile` is then not read. */
    capabilities?: string[];
    /** The files the snapshot adds, the commits it reaches, and sizes its index gives where they are not the text's. */
    snapshot?: { files: Record<string, string>; commits: string[]; sizes?: Record<string, number> };
    /** The space's title: the spec's own `app` unless a case names one. */
    title?: string;
    /** The space has a repository address and root commit (true, the default), or is a wiki with none. */
    repoUrl?: boolean;
    /** The space holds the snapshot an earlier run left (true, the default). */
    snapshotRow?: boolean;
    /** The maintenance settings name the workspace (true, the default). */
    workspace?: boolean;
    /** The space's review mode: automatic unless a case names another. */
    reviewMode?: 'manual' | 'tiered' | 'automatic';
    /** The space is marked: Orbit-platform rules are off-topic in it (`maintenance.platformKnowledge`). */
    platformKnowledge?: 'off_topic';
  } = {},
): Promise<Fixture> {
  const runnerId = randomUUID();
  await h.prisma.runner.create({
    data: {
      id: runnerId, name: `maintain-${runnerId.slice(0, 8)}`, ownerId: h.ownerId, tokenHash: `hash-${runnerId}`,
      capabilities: over.capabilities ?? (over.wholeFile === true ? [WIKI_REPO_OP_CAPABILITY, WIKI_REPO_OP_READ_CAPABILITY] : [WIKI_REPO_OP_CAPABILITY]),
      capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(),
    },
  });
  const workspaceId = randomUUID();
  await h.prisma.workspace.create({
    data: { id: workspaceId, ownerId: h.ownerId, name: 'maintain checkout', runnerId, workDir: '/tmp/maintain-spec' },
  });
  await reconcileMachineFromWorkspace(h.prisma, workspaceId);
  const spaceId = randomUUID();
  await h.prisma.wikiSpace.create({
    data: {
      id: spaceId, ownerId: h.ownerId, slug: `maintain-${spaceId.slice(0, 8)}`, title: over.title ?? 'app',
      repoUrlNorm: over.repoUrl === false ? null : `github.com/example/app-${spaceId.slice(0, 8)}`,
      rootCommitSha: over.repoUrl === false ? null : 'b'.repeat(40),
      settings: {
        reviewMode: over.reviewMode ?? 'automatic',
        maintenance: { enabled: true, workspaceId: over.workspace === false ? null : workspaceId, provider: 'local-vllm',
          ...(over.platformKnowledge ? { platformKnowledge: over.platformKnowledge } : {}) },
      },
    },
  });
  const sessionId = randomUUID();
  await h.prisma.session.create({
    data: {
      id: sessionId, title: '修 fixture 的端口', prompt: 'p', ownerId: h.ownerId, creatorId: h.ownerId,
      dispatchOrigin: 'USER', turnState: null, finishedAt: new Date(), lastTurnAt: new Date(), workspaceId,
    },
  });
  // The failing test's call, as ingest records it; a dossier line and a source name it by its tool_use id.
  const callId = (await recordToolCall(h.sql, { sessionId, name: 'Bash', output: '$ go test ./... → ERR: connect ECONNREFUSED 127.0.0.1:9000' })).toolUseId!;
  // The snapshot the run reads: the index the runner would have uploaded, and the sha the op names.
  const extra = Object.entries(over.snapshot?.files ?? {});
  const index = JSON.stringify({
    sha: REPO.sha, date: '2026-09-20',
    files: [
      ...REPO.paths.map((path) => ({ path, size: 100 })),
      ...extra.map(([path, text]) => ({ path, size: over.snapshot?.sizes?.[path] ?? Buffer.byteLength(text, 'utf8') })),
    ],
    docs: [
      { path: 'docs/README.md', title: 'App', headings: [{ level: 1, text: 'App' }] },
      ...extra.filter(([path]) => path.endsWith('.md')).map(([path, text]) => indexedDoc(path, text)),
    ],
    symbols: { 'src/app.go': ['main'] },
    contracts: null,
    commits: over.snapshot?.commits ?? REPO.commits,
    readme: REPO.readme,
  });
  if (over.snapshotRow !== false) {
    await h.sql.query(
      `INSERT INTO "wiki_repo_snapshot"("space_id","owner_id","sha","digest","size_bytes","fragment_count")
       VALUES ($1,$2,$3,$4,$5,1)`,
      [spaceId, h.ownerId, REPO.sha, 'c'.repeat(64), Buffer.byteLength(index, 'utf8')],
    );
    await h.sql.query(`INSERT INTO "wiki_repo_snapshot_fragment"("space_id","ordinal","content") VALUES ($1,0,$2)`, [spaceId, index]);
  }
  // The cursor: the watermark at the beginning, and the position the page below hands out, issued — the
  // advance the run makes is checked against it, as the real route's would be.
  const position = { at: new Date('2026-09-20T00:00:00.000Z'), kind: 'session_settled', ref: sessionId };
  await h.sql.query(
    `INSERT INTO "wiki_cursor"("id","space_id","owner_id","source","issued_at","issued_kind","issued_ref")
     VALUES ($1,$2,$3,'facts',$4,$5,$6)`,
    [randomUUID(), spaceId, h.ownerId, position.at.toISOString(), position.kind, position.ref],
  );
  for (let i = 0; i < (over.activeEntries ?? 0); i += 1) {
    await h.prisma.wikiEntry.create({
      data: {
        ownerId: h.ownerId, spaceId, kind: 'concept', title: `existing ${i}`, summary: 'a live entry', status: 'active',
        trust: 'auto', currentRevision: 1, fields: { definition: 'x', boundaries: 'y' }, topics: [], anchors: [],
      },
    });
  }
  const runId = randomUUID();
  const jobId = randomUUID();
  const token = over.expect === false ? null : encodeCursorToken(spaceId, position as never);
  await h.prisma.wikiMaintenanceRun.create({
    data: {
      id: runId, spaceId, ownerId: h.ownerId, jobId, due: 'backlog', backlog: 1, pendingSessions: 1,
      oldestPendingAt: position.at, catchUp: over.catchUp ?? null,
      ...(token ? { expectAt: position.at, expectKind: position.kind, expectRef: position.ref } : {}),
    },
  });
  await h.prisma.wikiJob.create({ data: { id: jobId, ownerId: h.ownerId, spaceId, kind: 'maintain', input: { runId }, state: 'queued' } });
  return { spaceId, workspaceId, runnerId, sessionId, callId, jobId, runId, position, token: token ?? '' };
}

/**
 * A document as the runner's snapshot indexes it (wiki_plan_repo.go `wikiPlanHeadings`): its ATX headings outside
 * fenced code — a fence closed only by its own kind — none of them empty, and its first level-1 heading as its title.
 */
function indexedDoc(file: string, text: string): { path: string; title: string; headings: Array<{ level: number; text: string }> } {
  const headings: Array<{ level: number; text: string }> = [];
  let fence = '';
  for (const line of text.split('\n')) {
    const opened = /^[\t\n\f\r ]*(```+|~~~+)/u.exec(line);
    if (opened) {
      const token = opened[1].slice(0, 3);
      if (fence === '') fence = token;
      else if (token === fence) fence = '';
      continue;
    }
    if (fence !== '') continue;
    const heading = /^(#{1,6})[\t\n\f\r ]+(.*?)[\t\n\f\r ]*#*[\t\n\f\r ]*$/u.exec(line);
    if (heading && heading[2].trim() !== '') headings.push({ level: heading[1].length, text: heading[2].trim() });
  }
  return { path: file, title: headings.find((one) => one.level === 1)?.text ?? '', headings };
}

/** The workers this case started; a case that fails halfway must not leave one claiming the next one's jobs. */
const live: Array<{ queue: WikiModelRequestQueue; executor: WikiJobExecutor }> = [];

afterEach(async () => {
  for (const one of live.splice(0)) {
    await one.executor.onModuleDestroy().catch(() => undefined);
    await one.queue.onModuleDestroy().catch(() => undefined);
  }
});

/**
 * The lease this spec's worker claims under: the deployment's own — the same lease and renewal every claim
 * outside a spec gets. No case of this spec is about a lease running out, so the harness must not claim under
 * a shortened one: the 400 ms it used to be is what made these cases red at load 40–65. A stall of the event
 * loop longer than the row's lease leaves the job take-over-able the moment the loop comes back, and the sweep
 * of the next pass runs it a second time — the case then reads the second attempt's work. And the stall a
 * loaded host produces here is not a fraction of a second: a run at load 39 had one of 24 s (2026-10-10).
 * wiki-jobs.pg.spec.ts is the one file that claims under a short lease on purpose: there the lease is the
 * subject. The last two cases of this file pin this margin the deterministic way.
 */
const HARNESS_LEASE_MS = WIKI_JOB.leaseSeconds * 1000;
const HARNESS_RENEW_MS = WIKI_JOB.renewSeconds * 1000;

/**
 * What the runner this spec plays announces as it settles an operation, as the `wiki_repo_op` channel's NOTIFY does:
 * a worker hears it, as the deployment's does, and its wait for an operation ends at once instead of at the next 2-second
 * poll — which, across this file's cases, was minutes of its time limit spent idle. `wake: false` leaves a worker the poll.
 */
const settledListeners = new Set<(opId: string) => void>();
const REPO_WAKE: WikiRepoOpWake = {
  onChange(listener) {
    settledListeners.add(listener);
    return () => settledListeners.delete(listener);
  },
};

/** What the runs of a case said as they went (`WikiJobContext.log`), every worker's; cleared by `clearWork`. */
const runLog: string[] = [];

/**
 * The worker under test, its kind map the one the worker module builds — with this spec's services. `leaseMs` and `renewMs` are
 * its jobs' lease and how often it is renewed: the deployment's, unless a case wants a worker whose job lease runs out only when
 * the case says so (the replay cases).
 */
function worker(h: Harness, over: { triageChallengesMax?: number; stalenessSweepMax?: number; repoWaitMs?: number; wake?: boolean; leaseMs?: number; renewMs?: number } = {}): { queue: WikiModelRequestQueue; executor: WikiJobExecutor } {
  const options = { leaseMs: HARNESS_LEASE_MS, renewMs: HARNESS_RENEW_MS, partialMs: 40, pollMs: 30 };
  const config_ = config(h);
  const queue = new WikiModelRequestQueue(
    h.prisma as unknown as PrismaService, config_,
    new WikiModelStatusProbe(h.prisma as unknown as PrismaService, config_), undefined, options,
  );
  const deps: WikiMaintainJobDeps = {
    prisma: h.prisma as unknown as PrismaService,
    wiki: h.service,
    maintenance: h.maintenance,
    docs: h.docs,
    plans: h.plans,
    repoOps: h.repoOps,
    model: MODEL,
    modelBaseUrl: h.model.base,
    repoWaitMs: over.repoWaitMs ?? 5_000,
    triageChallengesMax: over.triageChallengesMax,
    stalenessSweepMax: over.stalenessSweepMax,
    ...(over.wake === false ? {} : { repoWake: REPO_WAKE }),
  };
  const maintain = wikiMaintainJobRunner(deps);
  const runners: Record<string, WikiJobRunner> = {
    ...WIKI_JOB_RUNNERS,
    maintain: (context) => maintain({
      ...context,
      log: (message) => {
        runLog.push(message);
        context.log(message);
      },
    }),
  };
  const executor = new WikiJobExecutor(
    h.prisma as unknown as PrismaService, queue, { ...options, leaseMs: over.leaseMs ?? HARNESS_LEASE_MS, renewMs: over.renewMs ?? HARNESS_RENEW_MS }, runners,
  );
  live.push({ queue, executor });
  return { queue, executor };
}

async function modelUp(h: Harness): Promise<void> {
  await new WikiModelStatusProbe(h.prisma as unknown as PrismaService, config(h)).check();
}

/**
 * What one case leaves behind for the next: the jobs and requests of the account, and the fake model's
 * record of the calls.
 */
async function clearWork(h: Harness): Promise<void> {
  await h.sql.query('DELETE FROM "wiki_job" WHERE "owner_id" = $1', [h.ownerId]);
  await h.sql.query('DELETE FROM "wiki_model_request" WHERE "owner_id" = $1', [h.ownerId]);
  await h.sql.query('DELETE FROM "wiki_model_status"');
  runLog.length = 0;
  h.model.hits.length = 0;
  h.model.answer = () => '[]';
  h.model.fail = () => null;
  h.model.hold = async () => undefined;
  await modelUp(h);
}

/** What the runner this spec plays answers besides its defaults. */
interface RunnerPlay {
  failSnapshot?: boolean;
  /** Every snapshot fails with this error, as the runner words it (`wikiRepoOpCheckout` on a folder that is not git). */
  snapshotError?: string;
  /** Every snapshot fails with this reason beside its words, as a runner with `repoOps.reasons` answers (kept as result.reason). */
  snapshotReason?: string;
  /** Every snapshot stays queued, as on a runner that never answers it. */
  holdSnapshots?: boolean;
  holdReads?: boolean;
  /** An anchors operation stays queued, as on a runner whose fetch hangs. */
  holdAnchors?: boolean;
  /** The commit the runner says origin/main is at: the spec's own, unless a case has moved it. */
  snapshotSha?: string;
  checkAnchor?: (anchor: Record<string, unknown>) => Record<string, unknown>;
  /** Files whose reads are answered with their text — and cached, as the result route caches a read. */
  files?: Record<string, string>;
  /** What a diff between two commits names. */
  diff?: { files: Array<{ status: string; path: string }>; docs: string[] };
  /**
   * The files at each commit, by commit: a read is answered at the commit it names — a file the commit has with its
   * text, any other as missing — and every item is cached at that commit, as the result route settles a read.
   */
  filesAt?: Record<string, Record<string, string>>;
  /** What the diff from each commit names, by its `from`: a rename names where it came from and where it went. */
  diffs?: Record<string, { files: Array<{ status: string; path: string; from?: string }>; docs: string[] }>;
  /** Every diff fails, as on a checkout git cannot diff in. */
  failDiffs?: boolean;
  /**
   * Every snapshot answers with this index, settled through the real result route (`applyWikiRepoOps.applyWikiRepoOpResult`):
   * what the space keeps of it — or does not — is the server's own settle, the folder's path overlap among it.
   */
  snapshotIndex?: Record<string, unknown>;
}

/**
 * The runner this spec plays: every queued repository operation is answered at once, by kind — but a read, under
 * `holdReads`, which stays queued as on a runner whose fetch hangs.
 */
async function runRepoOps(h: Harness, over: RunnerPlay = {}): Promise<number> {
  const rows = await h.sql.query<{ id: string; kind: string; input: Record<string, unknown>; space_id: string }>(
    `SELECT "id", "kind", "input", "space_id" FROM "wiki_repo_op" WHERE "owner_id" = $1 AND "state" = 'queued' ORDER BY "created_at"`,
    [h.ownerId],
  ).then((result) => result.rows);
  for (const row of rows) {
    if (over.holdReads === true && row.kind === 'read') continue;
    if (over.holdAnchors === true && row.kind === 'anchors') continue;
    if (over.failSnapshot === true && row.kind === 'snapshot') {
      await h.sql.query(`UPDATE "wiki_repo_op" SET "state"='failed', "error"='the machine went away', "ended_at"=now() WHERE "id"=$1`, [row.id]);
      for (const listener of [...settledListeners]) listener(row.id);
      continue;
    }
    if (over.holdSnapshots === true && row.kind === 'snapshot') continue;
    if (over.snapshotIndex !== undefined && row.kind === 'snapshot') {
      const lease = randomUUID();
      const claimed = await h.sql.query<{ claim_generation: number }>(
        `UPDATE "wiki_repo_op" SET "state"='running', "lease_owner"=$2::uuid, "claim_generation"="claim_generation"+1,
                "claimed_at"=now(), "heartbeat_at"=now() WHERE "id"=$1 RETURNING "claim_generation"`,
        [row.id, lease],
      );
      const index = JSON.stringify(over.snapshotIndex);
      await h.repoOps.applyWikiRepoOpResult({
        id: row.id,
        body: {
          claimGeneration: Number(claimed.rows[0]!.claim_generation), leaseOwner: lease, state: 'succeeded',
          result: {
            sha: over.snapshotIndex.sha, index, bytes: Buffer.byteLength(index, 'utf8'),
            digest: createHash('sha256').update(index, 'utf8').digest('hex'), fragments: 1,
          },
        },
      });
      for (const listener of [...settledListeners]) listener(row.id);
      continue;
    }
    if (over.snapshotError !== undefined && row.kind === 'snapshot') {
      await h.sql.query(
        `UPDATE "wiki_repo_op" SET "state"='failed', "error"=$2, "result"=$3::jsonb, "ended_at"=now() WHERE "id"=$1`,
        [row.id, over.snapshotError, over.snapshotReason === undefined ? null : JSON.stringify({ reason: over.snapshotReason })],
      );
      for (const listener of [...settledListeners]) listener(row.id);
      continue;
    }
    if (over.failDiffs === true && row.kind === 'diff') {
      await h.sql.query(`UPDATE "wiki_repo_op" SET "state"='failed', "error"='git diff failed', "ended_at"=now() WHERE "id"=$1`, [row.id]);
      for (const listener of [...settledListeners]) listener(row.id);
      continue;
    }
    const input = row.input ?? {};
    const head = over.snapshotSha ?? REPO.sha;
    const from = String(input.from ?? '');
    const result = row.kind === 'snapshot'
      ? { sha: head }
      : row.kind === 'read'
        ? {
            read: over.filesAt
              ? { sha: String(input.sha ?? ''), items: await readItemsAt(h, row.space_id, input, over.filesAt), chars: 12 }
              : { sha: REPO.sha, items: await readItems(h, row.space_id, input, over.files ?? {}), chars: 12 },
          }
        : row.kind === 'diff'
          ? {
              diff: {
                from, to: String(input.to ?? ''),
                ...(over.diffs ? (over.diffs[from] ?? { files: [], docs: [] }) : { files: over.diff?.files ?? [], docs: over.diff?.docs ?? [] }),
              },
            }
          : {
              anchors: {
                sha: head,
                anchors: (Array.isArray(input.anchors) ? input.anchors : []).map(
                  (anchor: Record<string, unknown>) => over.checkAnchor?.(anchor) ?? {
                    ...anchor,
                    state: 'verified',
                    // A symbol's region hash is required of a symbol that was found and of nothing else.
                    ...(anchor.type === 'symbol' ? { regionSha256: 'd'.repeat(64) } : {}),
                  },
                ),
              },
            };
    await h.sql.query(`UPDATE "wiki_repo_op" SET "state"='succeeded', "result"=$2::jsonb, "ended_at"=now() WHERE "id"=$1`, [row.id, JSON.stringify(result)]);
    for (const listener of [...settledListeners]) listener(row.id);
  }
  return rows.length;
}

/** A read's items at the commit it names (`RunnerPlay.filesAt`), each cached there as the result route caches it. */
async function readItemsAt(
  h: Harness,
  spaceId: string,
  input: Record<string, unknown>,
  filesAt: Record<string, Record<string, string>>,
): Promise<Array<Record<string, unknown>>> {
  const sha = String(input.sha ?? '');
  const items: Array<Record<string, unknown>> = [];
  for (const item of (Array.isArray(input.items) ? input.items : []) as Array<{ path?: unknown }>) {
    const path = String(item.path ?? '');
    const text = filesAt[sha]?.[path];
    const stored = wikiStoredText(text ?? '');
    const held = {
      state: text === undefined ? 'missing' : 'found', content: stored.content, contentEncoding: stored.encoding,
      sizeBytes: BigInt(Buffer.byteLength(text ?? '', 'utf8')),
    };
    await h.prisma.wikiRepoFile.upsert({
      where: { spaceId_sha_path: { spaceId, sha, path } },
      create: { ownerId: h.ownerId, spaceId, sha, path, ...held },
      update: held,
    });
    items.push(text === undefined ? { path, found: false, chars: 0 } : { path, found: true, text, chars: [...text].length });
  }
  return items;
}

/** A read's items: a file the case gives is answered with its text, and cached as the result route caches a read; any other with a stub. */
async function readItems(h: Harness, spaceId: string, input: Record<string, unknown>, files: Record<string, string>): Promise<Array<Record<string, unknown>>> {
  const items: Array<Record<string, unknown>> = [];
  for (const item of (Array.isArray(input.items) ? input.items : []) as Array<{ path?: unknown }>) {
    const file = String(item.path ?? '');
    const text = files[file];
    if (text === undefined) {
      items.push({ path: file, found: true, text: 'package app\n', chars: 12 });
      continue;
    }
    const stored = wikiStoredText(text);
    const held = { state: 'found', content: stored.content, contentEncoding: stored.encoding, sizeBytes: BigInt(Buffer.byteLength(text, 'utf8')) };
    await h.prisma.wikiRepoFile.upsert({
      where: { spaceId_sha_path: { spaceId, sha: REPO.sha, path: file } },
      create: { ownerId: h.ownerId, spaceId, sha: REPO.sha, path: file, ...held },
      update: held,
    });
    items.push({ path: file, found: true, text, chars: [...text].length });
  }
  return items;
}

/**
 * How long `pass` waits for its work. It is a time and not a number of rounds: a round takes as long as its own few
 * statements, whatever the job does beside it, so 400 rounds were 15 to 22 seconds and cut off a healthy job still
 * writing its 400 entries, a transaction each. Below the 120 s a case that names a timeout gives itself, so what is
 * reported is where the work stood.
 */
const PASS_LIMIT_MS = 90_000;

/** Run the workers and the runner until `done`, or fail the case: a job left queued here is the next case's flake. */
async function pass(
  h: Harness,
  which: { queue: WikiModelRequestQueue; executor: WikiJobExecutor },
  done: () => Promise<boolean>,
  over: RunnerPlay = {},
): Promise<void> {
  const deadline = Date.now() + PASS_LIMIT_MS;
  while (Date.now() < deadline) {
    await which.executor.runOnce();
    await which.queue.runOnce();
    await runRepoOps(h, over);
    if (await done()) return;
    await delay(25);
  }
  const ops = await h.sql.query(`SELECT "kind","state","error" FROM "wiki_repo_op" WHERE "owner_id" = $1 ORDER BY "created_at"`, [h.ownerId]);
  assert.fail(`the worker did not finish: ${JSON.stringify(await jobRows(h))} repo ops ${JSON.stringify(ops.rows)}`);
}

/**
 * Block the event loop for `ms` (the loaded host's own stall, here on demand): no timer of this process fires
 * while it runs, which is what a busy machine does to the lease renewals of a worker on it.
 */
function stallEventLoop(ms: number): void {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    /* the loop is the point */
  }
}

interface JobRow {
  id: string;
  kind: string;
  state: string;
  input: { runId?: string } | null;
  report: Record<string, unknown> | null;
  error: string | null;
  failure_kind: string | null;
}

async function jobRows(h: Harness): Promise<JobRow[]> {
  return h.sql.query<JobRow>(
    `SELECT "id", "kind", "state", "input", "report", "error", "failure_kind" FROM "wiki_job"
      WHERE "owner_id" = $1 ORDER BY "created_at", "id"`, [h.ownerId],
  ).then((result) => result.rows);
}

async function jobOf(h: Harness, jobId: string): Promise<JobRow> {
  const rows = await h.sql.query<JobRow>(
    `SELECT "id", "kind", "state", "input", "report", "error", "failure_kind" FROM "wiki_job" WHERE "id" = $1`, [jobId],
  );
  return rows.rows[0]!;
}

/** The page the run reads: two dossiers — the port case and one about something else — and the position's token. */
function pageOf(fx: Fixture, options: { offTopic?: boolean; entries?: number; extraPage?: boolean } = {}): unknown {
  const port = dossier(fx, 'session-1', options.entries ?? 2);
  const werewolf = dossier(fx, 'session-2', 0, true);
  const dossiers = options.extraPage === true
    ? [port]
    : [port, ...(options.offTopic === false ? [] : [werewolf])].filter((one) => one !== null);
  return {
    spaceId: fx.spaceId,
    from: 'tok-watermark',
    cursor: fx.token || 'tok-expect',
    more: false,
    facts: dossiers.length,
    dossiers,
    batches: [],
    errorClusters: [],
    state: { position: null, backlog: dossiers.length, consecutiveFailures: 0 },
  };
}

/** One dossier, its lines the fixture's record, as the server's dossier route hands it out. */
function dossier(fx: Fixture, sessionId: string, entryCount: number, offTopic = false, page = 1): Record<string, unknown> {
  const command = 'go test ./...';
  const output = 'connect ECONNREFUSED 127.0.0.1:9000';
  const text = `SESSION: p${page} ${offTopic ? '设计狼人杀软件界面' : '修 fixture 的端口'}\n`
    + 'anthropic/claude-opus-5 · started 2026-09-20 · status SUCCEEDED\n\n'
    + 'L1 owner: 以后 fixture 里不要写死端口，一律从 fixture 的返回值里取。\n'
    + `L2 tool: $ ${command} → ERR: ${output}\n`
    + 'L3 agent: 根因：src/app.go 在导入时读取 PORT，fixture 之后才设置。\n';
  const sources = [
    { ref: 'L1', kind: 'turn', id: randomUUID(), spans: [{ start: 0, end: 27, text: '以后 fixture 里不要写死端口，一律从 fixture 的返回值里取。' }] },
    {
      ref: 'L2', kind: 'tool_call', id: fx.callId,
      spans: [{ start: 14, end: 14 + command.length, text: command }, { start: 28, end: 28 + output.length, text: output }],
    },
    { ref: 'L3', kind: 'event', id: randomUUID(), spans: [{ start: 0, end: 36, text: '根因：src/app.go 在导入时读取 PORT，fixture 之后才设置。' }] },
  ];
  return { sessionId, taskId: null, title: offTopic ? '狼人杀' : '修 fixture 的端口', text, tokens: 200, truncated: false, tainted: false, sources, hash: 'e'.repeat(64), unchanged: false };
}

/** What the fake model answers: an extraction per case file, a correction for a retry, a verdict otherwise. */
function extractor(fx: Fixture, entryCount: number): (hit: Hit) => string {
  return (hit) => {
    if (hit.prompt.includes('==== CASE FILE ====')) {
      if (hit.prompt.includes('狼人杀')) return '{"offTopic": true}';
      const page = Number(/SESSION: p(\d+)/u.exec(hit.prompt)?.[1] ?? '1');
      if (hit.prompt.includes('SOME ENTRIES IN YOUR ANSWER WERE REJECTED')) {
        return JSON.stringify([pitfall(fx, 'PORT 在导入时读取，fixture 之后再设无效', { quote: 'connect ECONNREFUSED 127.0.0.1:9000' })]);
      }
      const entries: Array<Record<string, unknown>> = [];
      for (let i = 0; i < entryCount; i += 1) {
        entries.push(pitfall(fx, `PORT 在导入时读取 p${page} ${i}`, { quote: 'connect ECONNREFUSED 127.0.0.1:9000' }));
      }
      // One anchored outside the repository, one principle, and one whose quote is not copied from its line —
      // the checks the runner's tests hold: foreign, owner-only and a retry.
      entries.push(pitfall(fx, `游戏面板渲染慢 p${page}`, { anchors: { paths: ['src/components/GameBoard.tsx'], commits: [] }, quote: 'connect ECONNREFUSED 127.0.0.1:9000' }));
      entries.push({ kind: 'principle', title: '一切从简', summary: '越简单越好。', statement: '从简', rationale: '少出错' });
      entries.push(pitfall(fx, `bad quote p${page}`, { quote: 'connection refused' }));
      return JSON.stringify(entries);
    }
    return '{"verdict":"supported","reason":"the cited turn says exactly this"}';
  };
}

/** A valid pitfall of the fixture's own record. */
function pitfall(fx: Fixture, title: string, over: { quote?: string; anchors?: Record<string, unknown> } = {}): Record<string, unknown> {
  return {
    kind: 'pitfall',
    title,
    summary: 'PORT 必须在导入前设好。',
    topic: 'testing',
    trigger: { paths: ['src/app.go'], commands: ['go test ./...'], errorSignature: 'connect ECONNREFUSED' },
    symptom: '测试报 ECONNREFUSED',
    cause: '导入时读取 PORT',
    fix: 'fixture 返回 url',
    anchors: over.anchors ?? { paths: ['src/app.go'], commits: [] },
    sources: [{ ref: 'L2', quote: over.quote ?? 'connect ECONNREFUSED 127.0.0.1:9000' }],
    verified: true,
  };
}

async function runRow(h: Harness, runId: string) {
  return h.prisma.wikiMaintenanceRun.findFirstOrThrow({ where: { id: runId } });
}

// ── A whole run ─────────────────────────────────────────────────────────────────────────────────

test('a server run reads, checks, proposes, advances, verifies and re-checks the anchors, and owes an articles job', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  h.model.answer = extractor(fx, 2);
  // The dossiers read is the server's own reader; this case hands it the pages the spec wrote.
  const page = pageOf(fx);
  h.maintenance.dossierPage = (async () => page) as unknown as WikiMaintenance['dossierPage'];

  const which = worker(h);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded');

  // The run row: succeeded, no op refused, the report and the job that ran it.
  const run = await runRow(h, fx.runId);
  assert.equal(run.outcome, 'succeeded');
  assert.equal(run.opsRefused, 0);
  assert.equal(run.jobId, fx.jobId);
  assert.ok(run.report, 'the report is kept on the run row');
  const report = run.report as Record<string, unknown>;
  assert.equal(report.sessions, 2);
  assert.equal(report.dossiers, 2);
  assert.equal(report.offTopic, 1, 'the werewolf case is taken as off topic and nothing is kept of it');
  const entries = report.entries as Record<string, number>;
  assert.equal(entries.foreign, 1, 'the game-board entry is another repository\'s knowledge');
  assert.equal(entries.principles, 1, 'a principle is counted and set aside');
  assert.equal(entries.dropped, 0, 'the bad quote was corrected by the retry, so nothing stays dropped');
  const ops = report.ops as Record<string, number>;
  assert.equal(ops.refused, 0);
  assert.equal(ops.recorded, 3, 'two ports and the corrected one');
  assert.equal(ops.selfCheckDropped, 0);
  assert.equal(report.cursorAdvanced, true);
  const tokens = report.tokens as Record<string, number>;
  assert.ok(tokens.calls >= 4, `the extraction, the retry and the verdicts are calls: ${JSON.stringify(tokens)}`);
  assert.ok(tokens.input > 0 && tokens.output > 0);

  // The cursor moved to the page's position.
  const cursor = await h.prisma.wikiCursor.findFirstOrThrow({ where: { spaceId: fx.spaceId, source: 'facts' } });
  assert.equal(cursor.positionRef, fx.position.ref);
  assert.equal(cursor.positionKind, fx.position.kind);
  assert.equal(cursor.consecutiveFailures, 0);

  // The model was asked once per dossier through the queue, the retry under its own unit.
  const requests = await h.sql.query<{ step: string; unit: string }>(
    `SELECT "step", "unit" FROM "wiki_model_request" WHERE "owner_id" = $1 ORDER BY "enqueued_at", "id"`, [h.ownerId],
  ).then((result) => result.rows);
  assert.deepEqual(requests.filter((row) => row.step === 'extract').map((row) => row.unit).sort(), ['session-1', 'session-1#retry', 'session-2']);
  assert.ok(requests.some((row) => row.step === 'verify'), 'the run verified its own ops');

  // The changesets are the run's: origin maintenance, under its wiki job, and their ops were applied by the
  // verdicts the run itself asked for.
  const changesets = await h.prisma.wikiChangeset.findMany({ where: { ownerId: h.ownerId, spaceId: fx.spaceId } });
  assert.ok(changesets.length >= 1);
  for (const changeset of changesets) {
    assert.equal(changeset.origin, 'maintenance');
    assert.equal(changeset.jobId, fx.jobId);
    assert.equal(changeset.sessionId, null);
  }
  const opRows = await h.prisma.wikiChangesetOp.findMany({ where: { ownerId: h.ownerId, changeset: { spaceId: fx.spaceId } } });
  assert.equal(opRows.length, 3);
  assert.ok(opRows.every((op) => op.decision !== 'verifying'), 'every op the run recorded was verified by the run');

  // The anchors went through a repository operation, and the entries it checked are recorded.
  const repoOpKinds = await h.sql.query<{ kind: string }>(
    `SELECT "kind" FROM "wiki_repo_op" WHERE "owner_id" = $1 ORDER BY "created_at"`, [h.ownerId],
  ).then((result) => result.rows.map((row) => row.kind));
  assert.ok(repoOpKinds.includes('snapshot'));
  assert.ok(repoOpKinds.includes('anchors'));
  const anchors = report.anchors as Record<string, number>;
  assert.equal(anchors.entries, 3);
  const stored = await h.prisma.wikiEntry.findMany({ where: { ownerId: h.ownerId, spaceId: fx.spaceId, status: 'active' } });
  assert.equal(stored.length, 3);

  // No confirmed plan: no document was written, and the report says so.
  const docs = report.docs as Record<string, unknown>;
  assert.equal(docs.skipped, 'no_confirmed_plan');

  // The articles job the run's end owes: one, queued, at background priority.
  const jobs = await jobRows(h);
  const articles = jobs.filter((job) => job.kind === 'articles');
  assert.equal(articles.length, 1);
  assert.equal(articles[0]!.state, 'queued');
});

test('a topic-less space on a non-Orbit repository gets none of the default topics: the prompt lists none, and the entry keeps the slug the model names', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { title: 'Release Garden' });
  const named = 'Release Notes!';
  let extraction = '';
  h.model.answer = (hit) => {
    if (hit.prompt.includes('==== CASE FILE ====')) {
      if (hit.prompt.includes('狼人杀')) return '{"offTopic": true}';
      extraction = hit.prompt;
      return JSON.stringify([{ ...pitfall(fx, 'A release is cut from a clean branch'), topic: named }]);
    }
    return '{"verdict":"supported","reason":"the cited turn says exactly this"}';
  };
  const page = pageOf(fx);
  h.maintenance.dossierPage = (async () => page) as unknown as WikiMaintenance['dossierPage'];

  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state));
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');

  // The extraction prompt lists no topic at all, and asks the model to name its own.
  assert.ok(extraction.includes('This space has no topics yet: name each entry\'s own topic'), extraction);
  for (const topic of ORBIT_SPACE_TOPICS) {
    assert.ok(!extraction.includes(`- ${topic.slug}: `), `the prompt lists no default topic ${topic.slug}`);
  }

  // The entry carries the model's slug, normalized, and none of the defaults it did not name.
  const stored = await h.prisma.wikiEntry.findMany({ where: { ownerId: h.ownerId, spaceId: fx.spaceId, status: 'active' } });
  assert.equal(stored.length, 1);
  assert.deepEqual(stored[0]!.topics, ['release-notes']);
  for (const topic of ORBIT_SPACE_TOPICS) {
    assert.ok(!stored[0]!.topics.includes(topic.slug), `the entry is not filed under the default topic ${topic.slug}`);
  }
});

test('two spaces, one marked off_topic: the marked run drops and counts the platform rule, the unmarked keeps it, and no existing entry changes', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const marked = await fixture(h, { platformKnowledge: 'off_topic' });
  const plain = await fixture(h);
  const platformTitle = 'Bash run_in_background is blocked by Orbit hook';
  const old: Record<string, Awaited<ReturnType<typeof h.prisma.wikiEntry.create>>> = {};
  for (const [name, fx] of [['marked', marked], ['plain', plain]] as const) {
    old[name] = await h.prisma.wikiEntry.create({
      data: {
        ownerId: h.ownerId, spaceId: fx.spaceId, kind: 'concept', title: `${platformTitle} (older)`, summary: 'an Orbit hook rule already kept', status: 'active',
        trust: 'auto', currentRevision: 1, fields: { definition: 'x', boundaries: 'y' }, topics: [], anchors: [],
      },
    });
  }
  h.model.answer = (hit) => {
    if (hit.prompt.includes('==== CASE FILE ====')) {
      if (hit.prompt.includes('狼人杀')) return '{"offTopic": true}';
      return JSON.stringify([pitfall(marked, platformTitle), pitfall(marked, 'PORT is read at import')]);
    }
    return '{"verdict":"supported","reason":"the cited turn says exactly this"}';
  };
  const pages = new Map([[marked.spaceId, pageOf(marked)], [plain.spaceId, pageOf(plain)]]);
  h.maintenance.dossierPage = (async (_owner: string, spaceId: string) => pages.get(spaceId)) as unknown as WikiMaintenance['dossierPage'];
  const before = await h.prisma.wikiEntry.findMany({ where: { id: { in: [old.marked!.id, old.plain!.id] } }, orderBy: { id: 'asc' } });

  await pass(h, worker(h), async () => {
    const jobs = await Promise.all([marked, plain].map((fx) => jobOf(h, fx.jobId)));
    return jobs.every((job) => ['succeeded', 'failed'].includes(job.state));
  });
  for (const fx of [marked, plain]) assert.equal((await jobOf(h, fx.jobId)).state, 'succeeded', (await jobOf(h, fx.jobId)).error ?? '');

  const reportOf = async (fx: Fixture) => (await runRow(h, fx.runId)).report as { entries: Record<string, number> };
  assert.equal((await reportOf(marked)).entries.platform, 1, 'the one on-topic dossier made one');
  assert.equal((await reportOf(plain)).entries.platform, undefined, 'an unmarked space reports no such count');
  const titles = async (fx: Fixture) => (await h.prisma.wikiChangesetOp.findMany({ where: { ownerId: h.ownerId, changeset: { spaceId: fx.spaceId } } }))
    .map((op) => JSON.stringify(op.payload));
  assert.ok(!(await titles(marked)).some((text) => text.includes(platformTitle)), 'the marked space proposes no platform entry');
  assert.ok((await titles(plain)).some((text) => text.includes(platformTitle)), 'the unmarked space keeps it');

  // Entries that were there are as they were: no status, no field, no revision moved by the rule.
  const after = await h.prisma.wikiEntry.findMany({ where: { id: { in: [old.marked!.id, old.plain!.id] } }, orderBy: { id: 'asc' } });
  assert.deepEqual(after, before);
  assert.ok(after.every((row) => row.status === 'active'));
  const asked = h.model.hits.filter((hit) => hit.prompt.includes('==== CASE FILE ===='));
  assert.ok(asked.some((hit) => hit.prompt.includes('do NOT extract rules of the Orbit platform itself')));
  assert.ok(asked.some((hit) => !hit.prompt.includes('Orbit platform itself')));
});

// ── A run that cannot read the repository (docs/wiki-repo-tiers-design.md §2–§3, §10 P1) ─────────────────

/** The run row's repository tier and reason (migration 0514), read raw: what the health line and Activity will read. */
async function runTier(h: Harness, runId: string): Promise<{ repo_tier: string | null; repo_reason: string | null }> {
  const rows = await h.sql.query<{ repo_tier: string | null; repo_reason: string | null }>(
    `SELECT "repo_tier", "repo_reason" FROM "wiki_maintenance_run" WHERE "id" = $1`, [runId],
  );
  return rows.rows[0]!;
}

/** An extraction whose entries name no code anchor: what a run with no snapshot keeps as it always did. */
function sessionsExtractor(fx: Fixture): (hit: Hit) => string {
  return (hit) => {
    if (hit.prompt.includes('==== CASE FILE ====')) {
      if (hit.prompt.includes('狼人杀')) return '{"offTopic": true}';
      return JSON.stringify([
        pitfall(fx, 'PORT 在导入时读取，fixture 之后再设无效', { anchors: { paths: [], commits: [] } }),
        pitfall(fx, 'fixture 不写死端口', { anchors: { paths: [], commits: [] } }),
      ]);
    }
    return '{"verdict":"supported","reason":"the cited turn says exactly this"}';
  };
}

/**
 * One run on the sessions tier (design §2.1 tier 0): it ends succeeded, proposes the case files' entries, moves the
 * cursor, asks the runner for no anchors, diff or read, writes no document, and says which tier it ran on and why.
 */
async function assertSessionsRun(
  h: Harness, fx: Fixture, reason: string, play: RunnerPlay, title: string,
  over: { tier?: string; attempts?: number; repoWaitMs?: number; detail?: RegExp } = {},
): Promise<{ backoffs: number[] }> {
  h.model.answer = sessionsExtractor(fx);
  const page = pageOf(fx);
  h.maintenance.dossierPage = (async () => page) as unknown as WikiMaintenance['dossierPage'];
  const tier = over.tier ?? 'sessions';
  const attempts = over.attempts ?? 1;
  // The infra backoff each retry was put on (seconds ahead of now when the attempt before it ended), which the case
  // then skips so as not to wait it out.
  const backoffs: number[] = [];
  await pass(h, worker(h, { repoWaitMs: over.repoWaitMs }), async () => {
    const { rows: [row] } = await h.sql.query<{ state: string; ahead: number | null }>(
      `SELECT "state", EXTRACT(EPOCH FROM ("next_attempt_at" - now()))::float8 AS "ahead" FROM "wiki_job" WHERE "id" = $1`, [fx.jobId],
    );
    if (row.state === 'queued' && row.ahead !== null && row.ahead > 0) {
      backoffs.push(Math.round(row.ahead));
      await h.sql.query(`UPDATE "wiki_job" SET "next_attempt_at" = now() WHERE "id" = $1`, [fx.jobId]);
    }
    return ['succeeded', 'failed'].includes(row.state);
  }, play);
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');

  const run = await runRow(h, fx.runId);
  assert.equal(run.outcome, 'succeeded', run.error ?? '');
  assert.equal(run.failureKind, null);
  assert.equal(run.attempts, attempts, attempts === 1 ? 'a repository that cannot be read is not retried' : `tried ${attempts} times`);
  const snapshots = await h.sql.query(`SELECT 1 FROM "wiki_repo_op" WHERE "space_id" = $1 AND "kind" = 'snapshot'`, [fx.spaceId]);
  assert.equal(snapshots.rowCount, ['no_workspace', 'runner_offline', 'runner_missing', 'runner_upgrade'].includes(reason) ? 0 : attempts, 'how many times the runner was asked');
  assert.deepEqual(await runTier(h, fx.runId), { repo_tier: tier, repo_reason: reason });
  // What the health line says of it (migration 0519): the reason as one sentence, and when the probe read it.
  const { rows: [said] } = await h.sql.query<{ repo_detail: string | null; repo_checked_at: Date | null }>(
    `SELECT "repo_detail", "repo_checked_at" FROM "wiki_maintenance_run" WHERE "id" = $1`, [fx.runId],
  );
  assert.ok(said!.repo_detail, 'the run wrote its reason as a sentence');
  if (over.detail) assert.match(said!.repo_detail!, over.detail);
  assert.ok(said!.repo_checked_at, 'and when it read the repository');
  const report = run.report as Record<string, unknown>;
  assert.deepEqual(report.repo, { tier, reason });
  assert.equal(report.dossiers, 2);
  assert.equal(report.offTopic, 1);
  const ops = report.ops as Record<string, number>;
  assert.equal(ops.recorded, 2, `the case file's two entries are proposed: ${JSON.stringify(report)}`);
  assert.equal(ops.refused, 0);
  assert.equal(report.cursorAdvanced, true);
  const opRows = await h.prisma.wikiChangesetOp.findMany({ where: { ownerId: h.ownerId, changeset: { spaceId: fx.spaceId } } });
  assert.equal(opRows.length, 2);

  // The cursor moved to the page's position.
  const cursor = await h.prisma.wikiCursor.findFirstOrThrow({ where: { spaceId: fx.spaceId, source: 'facts' } });
  assert.equal(cursor.positionRef, fx.position.ref);
  assert.equal(cursor.consecutiveFailures, 0);

  // The extraction was told what the repository is by the space's title, there being no README to quote.
  const extraction = h.model.hits.find((hit) => hit.prompt.includes('==== CASE FILE ====') && !hit.prompt.includes('狼人杀'));
  assert.ok(extraction, 'the extraction asked the model');
  assert.match(extraction.prompt, new RegExp(`THE REPOSITORY: [^\\n]*${title}`, 'u'));

  // Nothing but the snapshot (or nothing at all) went to the runner; the code anchors and documents wait.
  const kinds = await h.sql.query<{ kind: string }>(`SELECT "kind" FROM "wiki_repo_op" WHERE "owner_id" = $1 AND "space_id" = $2`, [h.ownerId, fx.spaceId])
    .then((result) => result.rows.map((row) => row.kind));
  assert.deepEqual(kinds.filter((kind) => kind !== 'snapshot'), []);
  assert.equal((report.docs as Record<string, unknown>).skipped, 'no_repository');
  return { backoffs };
}

test('a workspace that is not a git checkout: the run goes on from the sessions — succeeded, entries proposed, the cursor moved, the run row on tier sessions for not_git', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { title: 'Spec Garden', wholeFile: true });
  await assertSessionsRun(h, fx, 'not_git', { snapshotError: '/tmp/maintain-spec is not a git checkout: exit status 128' }, 'Spec Garden');
});

test('a wiki with no repository address, on a folder that is not git: the same run, tier sessions for not_git', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { title: 'Notes Without Git', repoUrl: false, snapshotRow: false, wholeFile: true });
  await assertSessionsRun(h, fx, 'not_git', { snapshotError: '/tmp/maintain-spec is not a git checkout: exit status 128' }, 'Notes Without Git');
});

test('a space whose maintenance names no workspace runs on tier sessions for no_workspace, and asks the runner nothing', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { title: 'Nowhere Wiki', workspace: false, wholeFile: true });
  await assertSessionsRun(h, fx, 'no_workspace', {}, 'Nowhere Wiki');
  const asked = await h.sql.query(`SELECT 1 FROM "wiki_repo_op" WHERE "space_id" = $1`, [fx.spaceId]);
  assert.equal(asked.rowCount, 0);
});

// ── The failure classification (docs/wiki-repo-tiers-design.md §6, contract `repoOps.reasons`) ────────────────────

/**
 * Every premise a runner names: the runner is asked once, the job is not retried, and the run ends succeeded on tier
 * sessions — or tier wrong_repository for another repository's checkout, which does only what tier sessions does.
 */
const PREMISES: Array<{ reason: string; tier: string; error: string; detail: RegExp }> = [
  { reason: 'no_work_dir', tier: 'sessions', error: 'the operation names no working directory to read the repository in', detail: /^The workspace has no working directory$/u },
  { reason: 'not_found', tier: 'sessions', error: '/tmp/maintain-spec was not found on this machine: stat /tmp/maintain-spec: no such file or directory', detail: /^\/tmp\/maintain-spec was not found on maintain-[0-9a-f]{8}$/u },
  // The fixture's runner does not read folders (wiki-repo-op-folder/v1): upgrading it is what reads this folder (P4).
  { reason: 'not_git', tier: 'sessions', error: '/tmp/maintain-spec is not a git checkout: exit status 128', detail: /^Upgrade the runner to read folders$/u },
  { reason: 'too_many_files', tier: 'sessions', error: '/tmp/maintain-spec has more than 100000 files to read', detail: /^\/tmp\/maintain-spec has too many files to read$/u },
  { reason: 'wrong_repository', tier: 'wrong_repository', error: 'the checkout /tmp/maintain-spec is a clone of github.com/x/other, not of the space\'s repository github.com/x/app: nothing was read', detail: /^\/tmp\/maintain-spec is a clone of github\.com\/x\/other, not this wiki's repository$/u },
  { reason: 'root_mismatch', tier: 'wrong_repository', error: 'the checkout /tmp/maintain-spec does not start from the space\'s first commit bbbb: it is another repository behind the same URL, so nothing was read', detail: /^\/tmp\/maintain-spec does not share this wiki's first commit$/u },
  { reason: 'path_overlap', tier: 'wrong_repository', error: '/tmp/maintain-spec shares 12% of its files with the last snapshot', detail: /^\/tmp\/maintain-spec shares few files with the last snapshot$/u },
  { reason: 'fetch_refused', tier: 'sessions', error: 'the snapshot operation could not fetch origin\'s default branch into the checkout /tmp/maintain-spec, so nothing was read: git authentication failed: the remote refused the saved Git credential', detail: /^The git remote refused the credentials on maintain-[0-9a-f]{8}$/u },
];

for (const premise of PREMISES) {
  test(`a premise the runner names, ${premise.reason}: asked once, not retried, the run succeeded on tier ${premise.tier}`, { skip }, async () => {
    const h = await boot();
    await clearWork(h);
    const fx = await fixture(h, { title: 'Premise Wiki', wholeFile: true });
    await assertSessionsRun(h, fx, premise.reason, { snapshotError: premise.error, snapshotReason: premise.reason }, 'Premise Wiki', { tier: premise.tier, detail: premise.detail });
  });
}

test('an old runner names no reason: its words are read as the premise they say — wrong_repository, root_mismatch, fetch_refused — and none is retried', { skip }, async () => {
  for (const premise of PREMISES.filter((one) => ['wrong_repository', 'root_mismatch', 'fetch_refused', 'no_work_dir'].includes(one.reason))) {
    const h = await boot();
    await clearWork(h);
    const fx = await fixture(h, { title: 'Old Runner Wiki', wholeFile: true });
    await assertSessionsRun(h, fx, premise.reason, { snapshotError: premise.error }, 'Old Runner Wiki', { tier: premise.tier });
  }
});

test('the readiness premises — runner_offline, runner_missing, runner_upgrade — run on tier sessions and ask the runner nothing', { skip }, async () => {
  const breaks: Array<{ reason: string; change: (h: Harness, fx: Fixture) => Promise<unknown> }> = [
    { reason: 'runner_offline', change: (h, fx) => h.sql.query(`UPDATE "runner" SET "last_heartbeat_at" = now() - interval '1 hour' WHERE "id" = $1`, [fx.runnerId]) },
    { reason: 'runner_missing', change: (h, fx) => h.prisma.workspaceMachine.deleteMany({ where: { workspaceId: fx.workspaceId } }) },
    { reason: 'runner_upgrade', change: (h, fx) => h.sql.query(`UPDATE "runner" SET "capabilities" = '{}' WHERE "id" = $1`, [fx.runnerId]) },
  ];
  for (const one of breaks) {
    const h = await boot();
    await clearWork(h);
    const fx = await fixture(h, { title: 'Readiness Wiki', wholeFile: true });
    await one.change(h, fx);
    await assertSessionsRun(h, fx, one.reason, {}, 'Readiness Wiki');
  }
});

test(`a fetch the network fails (fetch_failed) is tried ${WIKI_REPO_PROBE.maxAttempts} times on the infra backoff, then the run goes on from the sessions and succeeded`, { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { title: 'Flaky Network Wiki', wholeFile: true });
  const error = 'the snapshot operation could not fetch origin\'s default branch into the checkout /tmp/maintain-spec, so nothing was read: fatal: unable to access: Could not resolve host';
  const { backoffs } = await assertSessionsRun(h, fx, 'fetch_failed', { snapshotError: error, snapshotReason: 'fetch_failed' }, 'Flaky Network Wiki', { attempts: WIKI_REPO_PROBE.maxAttempts });
  assert.equal(WIKI_REPO_PROBE.maxAttempts, 3);
  // The first retry goes out at once and the second after 10 s (jobs.retry, WIKI_JOB.retryBackoffSeconds).
  assert.deepEqual(backoffs.length, 1, `one retry waited: ${JSON.stringify(backoffs)}`);
  assert.ok(backoffs[0]! >= 8 && backoffs[0]! <= WIKI_JOB.retryBackoffSeconds[1]!, `the second retry was backed off ${backoffs[0]} s`);
  // The same fetch from an old runner, in its words alone: the same three tries.
  const h2 = await boot();
  await clearWork(h2);
  const fx2 = await fixture(h2, { title: 'Flaky Network Wiki', wholeFile: true });
  await assertSessionsRun(h2, fx2, 'fetch_failed', { snapshotError: error }, 'Flaky Network Wiki', { attempts: 3 });
});

test('the other transient failures — a runner gone silent (runner_lost), one that never answers (op_timeout), a failure with no reason (op_failed) — are tried 3 times, then the run succeeded on tier sessions', { skip }, async () => {
  const transients: Array<{ reason: string; play: RunnerPlay; repoWaitMs?: number }> = [
    { reason: 'runner_lost', play: { snapshotError: 'the runner\'s claim has been silent since 2026-11-11T05:00:00Z and no answer came: the runner gave up on it or is gone, so it is closed' } },
    { reason: 'op_failed', play: { snapshotError: 'the machine went away' } },
    { reason: 'op_timeout', play: { holdSnapshots: true }, repoWaitMs: 200 },
  ];
  for (const one of transients) {
    const h = await boot();
    await clearWork(h);
    const fx = await fixture(h, { title: 'Transient Wiki', wholeFile: true });
    await assertSessionsRun(h, fx, one.reason, one.play, 'Transient Wiki', { attempts: 3, repoWaitMs: one.repoWaitMs });
    await h.sql.query(`DELETE FROM "wiki_repo_op" WHERE "space_id" = $1`, [fx.spaceId]);
  }
});

test('a git checkout\'s run is on tier git with no reason, and still checks its anchors through the runner', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { wholeFile: true });
  h.model.answer = extractor(fx, 1);
  const page = pageOf(fx);
  h.maintenance.dossierPage = (async () => page) as unknown as WikiMaintenance['dossierPage'];
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state));
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.deepEqual(await runTier(h, fx.runId), { repo_tier: 'git', repo_reason: null });
  const report = (await runRow(h, fx.runId)).report as Record<string, unknown>;
  assert.deepEqual(report.repo, { tier: 'git', reason: null });
  assert.equal((report.entries as Record<string, number>).foreign, 1, 'with a snapshot, an entry anchored outside it is still foreign');
  assert.equal((report.anchors as Record<string, number>).entries, 2);
  assert.equal((report.docs as Record<string, unknown>).skipped, 'no_confirmed_plan');
});

// ── The folder tier (docs/wiki-repo-tiers-design.md §2.3, §4, §5.1, §5.3; P4) ─────────────────────────────────

/** A runner that reads folders, whole files and all, as a runner from P4 on declares. */
const FOLDER_RUNNER = [WIKI_REPO_OP_CAPABILITY, WIKI_REPO_OP_READ_CAPABILITY, WIKI_REPO_OP_FOLDER_CAPABILITY];
/** Two tree hashes of the folder: as it is, and a moment later. */
const TREE_ONE = createHash('sha1').update('the folder as it is').digest('hex');
const TREE_TWO = createHash('sha1').update('the folder a moment later').digest('hex');
const FOLDER_APP = 'package app\n\n// main starts the app.\nfunc main() {\n\tserve()\n}\n';

/** A folder's index as the runner builds it (wiki_repo_folder.go): source folder, a hash a file, and no commits. */
function folderIndex(sha: string, paths: readonly string[] = REPO.paths): Record<string, unknown> {
  return {
    sha, date: '2026-11-11T00:00:00Z', source: 'folder',
    files: paths.map((path) => ({ path, size: 100, hash: createHash('sha256').update(path).digest('hex') })),
    docs: [{ path: 'docs/README.md', title: 'App', headings: [{ level: 1, text: 'App' }] }],
    symbols: { 'src/app.go': ['main()'] }, contracts: null, commits: [], readme: REPO.readme,
  };
}

/** The space holds the folder's snapshot at `sha`, as the result route leaves one (`source` folder, migration 0521). */
async function holdFolderSnapshot(h: Harness, spaceId: string, sha: string): Promise<void> {
  const index = JSON.stringify(folderIndex(sha));
  await h.sql.query(`DELETE FROM "wiki_repo_snapshot" WHERE "space_id" = $1`, [spaceId]);
  await h.sql.query(
    `INSERT INTO "wiki_repo_snapshot"("space_id","owner_id","sha","digest","size_bytes","fragment_count","source")
     VALUES ($1,$2,$3,$4,$5,1,'folder')`,
    [spaceId, h.ownerId, sha, createHash('sha256').update(index).digest('hex'), Buffer.byteLength(index, 'utf8')],
  );
  await h.sql.query(`INSERT INTO "wiki_repo_snapshot_fragment"("space_id","ordinal","content") VALUES ($1,0,$2)`, [spaceId, index]);
}

/** A confirmed plan of one document whose one section cites src/app.go: what the documents step writes and compares. */
async function planCitingTheApp(h: Harness, spaceId: string): Promise<void> {
  await h.prisma.wikiPlan.create({
    data: {
      spaceId, ownerId: h.ownerId, version: 1, status: 'confirmed', origin: 'owner', authorUserId: h.ownerId,
      confirmedByUserId: h.ownerId, confirmedAt: new Date(), docsMin: 1, docsMax: 10, gate: {},
      categories: [{ key: 'dev', title: 'Development', question: 'How it works', forAgents: true }],
      docs: {
        create: [{
          position: 0, category: 'dev', slug: 'startup', title: 'Startup', question: 'How does the app start?',
          audience: ['a new developer'], scopeIn: ['startup'], lengthMin: 400, lengthMax: 4000,
          sections: {
            create: [{
              position: 0, key: 'main', title: 'main', kind: 'flow', covers: 'what main does.', length: 400,
              sources: { docs: [], code: [{ path: 'src/app.go', symbols: [] }], contracts: [], sessions: null },
            }],
          },
        }],
      },
    },
  });
}

test('a folder that is not git, on a runner that reads folders: tier folder; its path and symbol anchors are checked there and recorded at its tree hash, a commit anchor keeps its check, and a section written at another tree is left to its fingerprint', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { capabilities: FOLDER_RUNNER, snapshotRow: false });
  await holdFolderSnapshot(h, fx.spaceId, TREE_ONE);
  noDossiers(h, fx);
  const commitCheck = checkedOn('verified', {}, ANCHOR_REPO.commit);
  const [pathEntry, symbolEntry, commitEntry] = await anchoredEntries(h, fx.spaceId, 'f01de401', [
    [{ type: 'path', path: 'src/app.go' }, { type: 'path', path: 'src/gone.go' }],
    [{ type: 'symbol', path: 'src/app.go', symbol: 'main' }],
    [{ type: 'commit', sha: ANCHOR_REPO.commit, check: commitCheck }, { type: 'path', path: 'README.md' }],
  ]);
  await planCitingTheApp(h, fx.spaceId);
  h.model.answer = (hit) => writerAnswer(hit.prompt);
  const at = (sha: string): RunnerPlay => ({ snapshotSha: sha, filesAt: { [sha]: { 'src/app.go': FOLDER_APP } }, checkAnchor: runnerAt(['src/gone.go']) });
  const settled = (jobId: string) => async () => ['succeeded', 'failed'].includes((await jobOf(h, jobId)).state);

  await pass(h, worker(h), settled(fx.jobId), at(TREE_ONE));
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.deepEqual(await runTier(h, fx.runId), { repo_tier: 'folder', repo_reason: null });
  const report = (await runRow(h, fx.runId)).report as Record<string, unknown>;
  assert.deepEqual(report.repo, { tier: 'folder', reason: null });
  // Every operation of the run allowed the folder: the runner declared it.
  const ops = await h.sql.query<{ kind: string; allow: boolean | null }>(
    `SELECT "kind", ("input"->>'allowFolder')::boolean AS "allow" FROM "wiki_repo_op" WHERE "job_id" = $1`, [fx.jobId]);
  assert.ok(ops.rows.length >= 3 && ops.rows.every((op) => op.allow === true), JSON.stringify(ops.rows));
  // The path and symbol anchors went to the folder; the commit anchor did not.
  assert.deepEqual((await anchorsAsked(h, fx.jobId)).sort(),
    ['path README.md', 'path src/app.go', 'path src/gone.go', 'symbol src/app.go#main'].sort());
  const checksOf = async (entryId: string) => (await entryAnchors(h, entryId) as Array<{ check?: Record<string, unknown> }>).map((anchor) => anchor.check);
  const paths = await checksOf(pathEntry!);
  assert.deepEqual(paths.map((check) => [check?.state, check?.ref, check?.source]), [['verified', TREE_ONE, 'folder'], ['missing', TREE_ONE, 'folder']]);
  const [symbol] = await checksOf(symbolEntry!);
  assert.deepEqual([symbol?.state, symbol?.ref, symbol?.source, symbol?.regionSha256], ['verified', TREE_ONE, 'folder', ANCHOR_REPO.regionOf('main')]);
  const [commit, readme] = await checksOf(commitEntry!);
  assert.deepEqual(commit, commitCheck, 'a commit anchor is not checked on a folder: it keeps the check it had');
  assert.deepEqual([readme?.state, readme?.ref, readme?.source], ['verified', TREE_ONE, 'folder']);
  const docs = report.docs as { sections: Record<string, number>; error?: string };
  assert.equal(docs.error, undefined, String(docs.error));
  assert.ok(docs.sections.written >= 1, JSON.stringify(docs));
  const written = await h.sql.query<{ repo_sha: string }>(
    `SELECT x."repo_sha" FROM "wiki_doc_section" x JOIN "wiki_doc" d ON d."id" = x."doc_id" WHERE d."space_id" = $1 AND x."key" = 'main'`, [fx.spaceId]);
  assert.deepEqual(written.rows.map((row) => row.repo_sha), [TREE_ONE], 'the section is written at the tree hash');

  // The same tree again: every check holds there, so nothing is sent.
  const same = await runAgain(h, fx);
  await pass(h, worker(h), settled(same.jobId), at(TREE_ONE));
  assert.equal((await jobOf(h, same.jobId)).state, 'succeeded');
  assert.equal(await anchorsSent(h, same.jobId), 0, 'checks made on a folder hold at the same tree hash');

  // The folder moved on: every path and symbol is checked again at the new tree hash, and the section written at the old
  // one is taken as changed — its material read at the new tree is the same, so its fingerprint leaves it unwritten.
  await holdFolderSnapshot(h, fx.spaceId, TREE_TWO);
  const moved = await runAgain(h, fx);
  await pass(h, worker(h), settled(moved.jobId), at(TREE_TWO));
  const movedJob = await jobOf(h, moved.jobId);
  assert.equal(movedJob.state, 'succeeded', movedJob.error ?? '');
  assert.equal(await anchorsSent(h, moved.jobId), 5 - 1, 'the path and symbol anchors, not the commit one');
  assert.deepEqual((await checksOf(pathEntry!)).map((check) => check?.ref), [TREE_TWO, TREE_TWO]);
  assert.deepEqual((await checksOf(commitEntry!))[0], commitCheck);
  const movedDocs = ((await runRow(h, moved.runId)).report as { docs: { affected: Record<string, number>; sections: Record<string, number>; error?: string } }).docs;
  assert.equal(movedDocs.error, undefined, String(movedDocs.error));
  assert.equal(movedDocs.affected.byRepo, 1, 'written at another tree hash, the section is taken as changed');
  assert.equal(movedDocs.sections.written, 0, JSON.stringify(movedDocs));
  assert.ok(movedDocs.sections.unchanged >= 1, JSON.stringify(movedDocs));
  assert.ok((await requestsOf(h, moved.jobId)).every(row => row.step === 'triageChallenges'), 'its fingerprint held: no writer call');
});

test('a runner that cannot read folders is not allowed one: a folder that is not git is tier sessions for not_git, and the run says to upgrade the runner', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { wholeFile: true });
  noDossiers(h, fx);
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state),
    { snapshotError: '/tmp/maintain-spec is not a git checkout: exit status 128', snapshotReason: 'not_git' });
  assert.equal((await jobOf(h, fx.jobId)).state, 'succeeded');
  assert.deepEqual(await runTier(h, fx.runId), { repo_tier: 'sessions', repo_reason: 'not_git' });
  const ops = await h.sql.query<{ input: Record<string, unknown> }>(`SELECT "input" FROM "wiki_repo_op" WHERE "job_id" = $1`, [fx.jobId]);
  assert.ok(ops.rows.every((op) => op.input.allowFolder === undefined), JSON.stringify(ops.rows));
  assert.ok(runLog.some((line) => line.includes('Upgrade the runner to read folders')), 'the run says to upgrade the runner');
  const detail = await h.sql.query<{ repo_detail: string | null }>(`SELECT "repo_detail" FROM "wiki_maintenance_run" WHERE "id" = $1`, [fx.runId]);
  assert.equal(detail.rows[0]!.repo_detail, 'Upgrade the runner to read folders', 'the health line\'s reason is the upgrade');
});

// A git checkout with no origin remote (docs/wiki-repo-tiers-design.md §2.1): the runner fetches nothing there
// (wikiRepoOpCheckout). A space with no repository address gets the folder's snapshot, marked noOrigin; a space with an
// address gets wrong_repository in the runner's words. Either is asked once.
test('a wiki with no repository address on a git checkout with no origin: tier folder, succeeded, the snapshot asked once, and the health line says it has no origin', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { capabilities: FOLDER_RUNNER, repoUrl: false, snapshotRow: false });
  noDossiers(h, fx);
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state),
    { snapshotIndex: { ...folderIndex(TREE_ONE), noOrigin: true } });
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.deepEqual(await runTier(h, fx.runId), { repo_tier: 'folder', repo_reason: null });
  const snapshots = await h.sql.query<{ state: string }>(`SELECT "state" FROM "wiki_repo_op" WHERE "job_id" = $1 AND "kind" = 'snapshot'`, [fx.jobId]);
  assert.deepEqual(snapshots.rows.map((row) => row.state), ['succeeded'], 'the snapshot is asked once');
  assert.deepEqual(
    await h.prisma.wikiRepoSnapshot.findFirstOrThrow({ where: { spaceId: fx.spaceId }, select: { sha: true, source: true } }),
    { sha: TREE_ONE, source: 'folder' },
  );
  const detail = await h.sql.query<{ repo_detail: string | null }>(`SELECT "repo_detail" FROM "wiki_maintenance_run" WHERE "id" = $1`, [fx.runId]);
  assert.equal(detail.rows[0]!.repo_detail, '/tmp/maintain-spec has no origin remote, so it is read as a folder');
});

test('a wiki with a repository address on a git checkout with no origin: wrong_repository, asked once, not retried, in words that say there is no origin', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { title: 'Local Clone Wiki', capabilities: FOLDER_RUNNER });
  await assertSessionsRun(h, fx, 'wrong_repository', {
    snapshotError: '/tmp/maintain-spec has no origin remote, so it cannot be checked against github.com/x/app',
    snapshotReason: 'wrong_repository',
  }, 'Local Clone Wiki', {
    tier: 'wrong_repository',
    detail: /^\/tmp\/maintain-spec has no origin remote, so it cannot be checked against this wiki's repository$/u,
  });
});

test('a space with a repository address whose folder shares less than half of the last snapshot\'s paths: wrong_repository for path_overlap, and the snapshot is not kept; one that shares half is', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  // The space holds the git snapshot an earlier run left: REPO.paths, three of them.
  const fx = await fixture(h, { capabilities: FOLDER_RUNNER });
  noDossiers(h, fx);
  const other = folderIndex(TREE_ONE, ['README.md', 'other/main.go', 'other/notes.md']);
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), { snapshotIndex: other });
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.deepEqual(await runTier(h, fx.runId), { repo_tier: 'wrong_repository', repo_reason: 'path_overlap' });
  const held = await h.prisma.wikiRepoSnapshot.findFirstOrThrow({ where: { spaceId: fx.spaceId }, select: { sha: true, source: true } });
  assert.deepEqual(held, { sha: REPO.sha, source: 'git' }, 'the folder\'s snapshot did not replace the space\'s');
  const op = await h.sql.query<{ state: string; error: string; result: Record<string, unknown> }>(
    `SELECT "state", "error", "result" FROM "wiki_repo_op" WHERE "job_id" = $1 AND "kind" = 'snapshot'`, [fx.jobId]);
  assert.equal(op.rows.length, 1, 'a premise is asked once');
  assert.equal(op.rows[0]!.state, 'failed');
  assert.equal(op.rows[0]!.result.reason, 'path_overlap');
  assert.match(op.rows[0]!.error, /^\/tmp\/maintain-spec shares 33% of its files with the last snapshot of github\.com\/example\/app-[0-9a-f]{8}: /u);
  // No code anchor was asked about, as on tier sessions.
  assert.equal(await anchorsSent(h, fx.jobId), 0);

  // Half of the last snapshot's paths is enough: the folder's snapshot is kept, source folder, and the run is on tier folder.
  const half = folderIndex(TREE_TWO, ['README.md', 'src/app.go', 'other/main.go']);
  const again = await runAgain(h, fx);
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, again.jobId)).state), { snapshotIndex: half });
  assert.equal((await jobOf(h, again.jobId)).state, 'succeeded');
  assert.deepEqual(await runTier(h, again.runId), { repo_tier: 'folder', repo_reason: null });
  assert.deepEqual(
    await h.prisma.wikiRepoSnapshot.findFirstOrThrow({ where: { spaceId: fx.spaceId }, select: { sha: true, source: true } }),
    { sha: TREE_TWO, source: 'folder' },
  );
});

test('Use this folder: after a path_overlap run, the owner\'s run with acceptFolder keeps the folder\'s snapshot, and the next run compares with it', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { capabilities: FOLDER_RUNNER });
  noDossiers(h, fx);
  const other = folderIndex(TREE_ONE, ['README.md', 'other/main.go', 'other/notes.md']);
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), { snapshotIndex: other });
  assert.deepEqual(await runTier(h, fx.runId), { repo_tier: 'wrong_repository', repo_reason: 'path_overlap' });
  assert.equal((await h.prisma.wikiRepoSnapshot.findFirstOrThrow({ where: { spaceId: fx.spaceId }, select: { source: true } })).source, 'git');

  // The owner presses Use this folder: a run now, due owner, whose snapshot is asked with acceptFolder.
  const accepted = await runWikiMaintenanceNow(h.prisma as unknown as PrismaService, { ownerId: h.ownerId, spaceId: fx.spaceId, acceptFolder: true });
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, accepted.jobId)).state), { snapshotIndex: other });
  const job = await jobOf(h, accepted.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  const snapshotOps = await h.sql.query<{ state: string; accept: boolean | null }>(
    `SELECT "state", ("input"->>'acceptFolder')::boolean AS "accept" FROM "wiki_repo_op" WHERE "job_id" = $1 AND "kind" = 'snapshot'`, [accepted.jobId]);
  assert.deepEqual(snapshotOps.rows, [{ state: 'succeeded', accept: true }]);
  assert.deepEqual(await runTier(h, accepted.runId), { repo_tier: 'folder', repo_reason: null });
  assert.deepEqual(
    await h.prisma.wikiRepoSnapshot.findFirstOrThrow({ where: { spaceId: fx.spaceId }, select: { sha: true, source: true } }),
    { sha: TREE_ONE, source: 'folder' },
    'the folder\'s snapshot landed',
  );
  const run = await h.prisma.wikiMaintenanceRun.findUniqueOrThrow({ where: { id: accepted.runId }, select: { due: true } });
  assert.equal(run.due, 'owner');

  // Later runs compare with it: the same folder, a moment later, is no longer another directory.
  const next = await runAgain(h, fx);
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, next.jobId)).state),
    { snapshotIndex: folderIndex(TREE_TWO, ['README.md', 'other/main.go', 'other/notes.md']) });
  assert.deepEqual(await runTier(h, next.runId), { repo_tier: 'folder', repo_reason: null });
});

// ── The code anchors of a run that could not read the repository (docs/wiki-repo-tiers-design.md §5.2, Q2) ──────

/** An extraction of one entry anchored as given: what a sessions-tier run keeps, anchors and all, marked deferred. */
function anchoredExtractor(fx: Fixture, title: string, anchors: Record<string, unknown>): (hit: Hit) => string {
  return (hit) => {
    if (hit.prompt.includes('==== CASE FILE ====')) {
      if (hit.prompt.includes('狼人杀')) return '{"offTopic": true}';
      return JSON.stringify([pitfall(fx, title, { anchors })]);
    }
    return '{"verdict":"supported","reason":"the cited turn says exactly this"}';
  };
}

/** The entries `<orbit_wiki_context>` hands a session of the fixture's workspace, by id. */
async function pushedOf(h: Harness, fx: Fixture): Promise<Set<string>> {
  const content = await appendWikiContext(h.prisma as unknown as Prisma.TransactionClient, {
    sessionId: fx.sessionId,
    turnId: randomUUID(),
    leaseGeneration: randomUUID(),
    ownerId: h.ownerId,
    workspaceId: fx.workspaceId,
    taskId: null,
    task: null,
    dispatchOrigin: 'USER',
    content: 'the upload test fails with ECONNREFUSED',
  }, { mode: 'on', canaryOwners: new Set<string>(), problems: [] });
  return new Set([...String(content).matchAll(/\(orbit-wiki:([0-9A-Za-z]+)\)/gu)].map((match) => toUuid(match[1]!)));
}

/** The anchors of an add op, wherever its payload keeps the draft. */
function opAnchors(payload: unknown): Array<Record<string, unknown>> {
  const body = (payload ?? {}) as Record<string, unknown>;
  const draft = (body.entry ?? body.draft ?? body) as Record<string, unknown>;
  return (draft.anchors ?? []) as Array<Record<string, unknown>>;
}

/**
 * A manual space whose workspace is not git: the sessions-tier run proposes the entry with its code anchors marked
 * deferred, the owner accepts it from Review, and it is live — and out of the push until a run that reads the code has
 * checked them. Returns the entry the accept made.
 */
async function deferredEntry(h: Harness, fx: Fixture, title: string, anchors: Record<string, unknown>): Promise<string> {
  await h.prisma.wikiSpaceWorkspace.create({ data: { spaceId: fx.spaceId, ownerId: h.ownerId, workspaceId: fx.workspaceId } });
  h.model.answer = anchoredExtractor(fx, title, anchors);
  const page = pageOf(fx);
  h.maintenance.dossierPage = (async () => page) as unknown as WikiMaintenance['dossierPage'];
  const play: RunnerPlay = { snapshotError: '/tmp/maintain-spec is not a git checkout: exit status 128', snapshotReason: 'not_git' };
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), play);
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  const report = (await runRow(h, fx.runId)).report as Record<string, unknown>;
  assert.deepEqual(report.repo, { tier: 'sessions', reason: 'not_git' });
  assert.equal((report.entries as Record<string, number>).foreign, 0, `an entry with code anchors is not another repository's: ${JSON.stringify(report)}`);

  // In Review, its code anchors deferred.
  const review = await h.service.listReview(h.ownerId, fx.spaceId);
  const ops = review.flatMap((changeset) => changeset.ops as Array<Record<string, unknown>>).filter((op) => op.op === 'add');
  assert.equal(ops.length, 1, JSON.stringify(review));
  const op = ops[0]!;
  assert.equal(op.decision, 'pending');
  const proposed = opAnchors(op.payload);
  assert.ok(proposed.length > 0, JSON.stringify(op.payload));
  for (const anchor of proposed) assert.equal(anchor.deferred, true, JSON.stringify(anchor));

  // The owner accepts it: live, its anchors deferred and never checked, and still not pushed.
  await h.service.decide(h.ownerId, h.ownerId, String(op.changesetId), [{ opId: String(op.id), action: 'accept' }] as never, null);
  const entry = await h.prisma.wikiEntry.findFirstOrThrow({ where: { ownerId: h.ownerId, spaceId: fx.spaceId, title } });
  assert.equal(entry.status, 'active');
  assert.equal(entry.anchorState, 'unchecked');
  for (const anchor of entry.anchors as Array<Record<string, unknown>>) {
    assert.equal(anchor.deferred, true);
    assert.equal(anchor.check, undefined);
  }
  assert.equal((await pushedOf(h, fx)).has(entry.id), false, 'an entry with a deferred code anchor nobody checked is not pushed');
  return entry.id;
}

test('a sessions-tier run keeps an entry\'s code anchors as deferred: in Review, not pushed once accepted; the first run that reads the code checks them, drops deferred, and pushes it', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { title: 'Deferred Garden', reviewMode: 'manual', wholeFile: true });
  const sha = 'f'.repeat(40);
  const entryId = await deferredEntry(h, fx, 'PORT 在导入时读取 deferred', { paths: ['src/app.go'], commits: [sha] });
  const anchors = (await h.prisma.wikiEntry.findFirstOrThrow({ where: { id: entryId } })).anchors as Array<Record<string, unknown>>;
  assert.deepEqual(anchors.map((anchor) => [anchor.type, anchor.path ?? anchor.sha]), [['path', 'src/app.go'], ['commit', sha]]);

  // A run on the git tier: the anchors go to the runner, are found, and lose deferred.
  const again = await runAgain(h, fx);
  noDossiers(h, fx);
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, again.jobId)).state));
  const job = await jobOf(h, again.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.deepEqual(((await runRow(h, again.runId)).report as Record<string, unknown>).repo, { tier: 'git', reason: null });
  const checked = await h.prisma.wikiEntry.findFirstOrThrow({ where: { id: entryId } });
  assert.equal(checked.anchorState, 'verified');
  for (const anchor of checked.anchors as Array<Record<string, unknown>>) {
    assert.equal(anchor.deferred, undefined, JSON.stringify(anchor));
    assert.equal((anchor.check as Record<string, unknown>).state, 'verified');
  }
  assert.equal((await pushedOf(h, fx)).has(entryId), true, 'checked, it is pushed by today\'s rules');
  const challenges = await h.prisma.wikiChangesetOp.count({ where: { ownerId: h.ownerId, entryId, op: 'challenge' } });
  assert.equal(challenges, 0);
});

test('the first check of a deferred entry finds none of its code anchors in this repository: one challenge saying so, and the entry is not deleted', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { title: 'Foreign Garden', reviewMode: 'manual', wholeFile: true });
  const entryId = await deferredEntry(h, fx, '游戏面板渲染慢 deferred', { paths: ['src/components/GameBoard.tsx'], commits: [] });

  const again = await runAgain(h, fx);
  noDossiers(h, fx);
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, again.jobId)).state), { checkAnchor: runnerAt(['src/components/GameBoard.tsx']) });
  const job = await jobOf(h, again.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  const entry = await h.prisma.wikiEntry.findFirstOrThrow({ where: { id: entryId } });
  assert.equal(entry.status, 'active', 'a challenge, never a delete: the owner accepted it');
  assert.equal(entry.anchorState, 'missing');
  assert.equal(entry.challenged, true);
  for (const anchor of entry.anchors as Array<Record<string, unknown>>) assert.equal(anchor.deferred, undefined);
  const challenges = await h.prisma.wikiChangesetOp.findMany({ where: { ownerId: h.ownerId, entryId, op: 'challenge' }, select: { payload: true, decision: true } });
  assert.equal(challenges.length, 1);
  assert.equal(challenges[0]!.decision, 'pending');
  assert.match(JSON.stringify(challenges[0]!.payload), /None of its code anchors exist in this repository/u);
  assert.equal((await pushedOf(h, fx)).has(entryId), false);
});

test('a folder-tier run takes no commit anchor an extraction names: its paths are held to the folder, nothing is deferred, an entry naming only commits is kept without code anchors, and both are pushed once accepted', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { title: 'Folder Garden', reviewMode: 'manual', capabilities: FOLDER_RUNNER, snapshotRow: false });
  await h.prisma.wikiSpaceWorkspace.create({ data: { spaceId: fx.spaceId, ownerId: h.ownerId, workspaceId: fx.workspaceId } });
  await holdFolderSnapshot(h, fx.spaceId, TREE_ONE);
  const sha = 'e'.repeat(40);
  const both = 'PORT 在导入时读取 folder';
  const commitOnly = 'PORT 的提交 folder';
  h.model.answer = (hit) => {
    if (hit.prompt.includes('==== CASE FILE ====')) {
      if (hit.prompt.includes('狼人杀')) return '{"offTopic": true}';
      return JSON.stringify([
        pitfall(fx, both, { anchors: { paths: ['src/app.go'], commits: [sha] } }),
        pitfall(fx, commitOnly, { anchors: { paths: [], commits: [sha] } }),
      ]);
    }
    return '{"verdict":"supported","reason":"the cited turn says exactly this"}';
  };
  const page = pageOf(fx);
  h.maintenance.dossierPage = (async () => page) as unknown as WikiMaintenance['dossierPage'];
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), { snapshotSha: TREE_ONE });
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  const report = (await runRow(h, fx.runId)).report as Record<string, unknown>;
  assert.deepEqual(report.repo, { tier: 'folder', reason: null });
  assert.equal((report.entries as Record<string, number>).foreign, 0, `an entry naming a commit is not another repository's: ${JSON.stringify(report)}`);

  // In Review: the first with its path alone, held to the folder; the second with no code anchor; nothing deferred.
  const review = await h.service.listReview(h.ownerId, fx.spaceId);
  const ops = review.flatMap((changeset) => changeset.ops as Array<Record<string, unknown>>).filter((op) => op.op === 'add');
  const titleOf = (payload: unknown): string => {
    const body = (payload ?? {}) as Record<string, unknown>;
    return String(((body.entry ?? body.draft ?? body) as Record<string, unknown>).title);
  };
  const byTitle = new Map(ops.map((op) => [titleOf(op.payload), op]));
  assert.deepEqual([...byTitle.keys()].sort(), [both, commitOnly].sort(), JSON.stringify(review));
  assert.deepEqual(opAnchors(byTitle.get(both)!.payload), [{ type: 'path', path: 'src/app.go' }]);
  assert.deepEqual(opAnchors(byTitle.get(commitOnly)!.payload), []);

  // Accepted, both are live with no deferred anchor, and both are pushed.
  for (const op of ops) {
    await h.service.decide(h.ownerId, h.ownerId, String(op.changesetId), [{ opId: String(op.id), action: 'accept' }] as never, null);
  }
  const pushed = await pushedOf(h, fx);
  for (const title of [both, commitOnly]) {
    const entry = await h.prisma.wikiEntry.findFirstOrThrow({ where: { ownerId: h.ownerId, spaceId: fx.spaceId, title } });
    assert.equal(entry.status, 'active');
    for (const anchor of (entry.anchors ?? []) as Array<Record<string, unknown>>) {
      assert.notEqual(anchor.type, 'commit', JSON.stringify(anchor));
      assert.equal(anchor.deferred, undefined, JSON.stringify(anchor));
    }
    assert.equal(pushed.has(entry.id), true, `${title} is pushed`);
  }
});

test('an op whose first answer is no verdict is asked again under a unit of its own, `<opId>#retry`, told why as the runner tells it, and gets its verdict there', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  const page = pageOf(fx);
  h.maintenance.dossierPage = (async () => page) as unknown as WikiMaintenance['dossierPage'];
  // The first asking about each op is answered in prose, which is no verdict; the second — the one that says why the last
  // answer was not taken — with a verdict.
  const extract = extractor(fx, 2);
  h.model.answer = (hit) => (!hit.prompt.includes('==== CASE FILE ====') && hit.prompt.includes('## Your answer')
    && !hit.prompt.includes('## Your last answer was not taken')
    ? 'The records bear every part of it out.'
    : extract(hit));
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state));
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');

  // No asking was refused as one made before with another call: the second pass reached the model, op by op.
  assert.deepEqual(runLog.filter((line) => line.includes('already exists with a different call')), []);
  assert.equal(runLog.filter((line) => line.includes('no verdict — the model\'s answer is not a verdict (no JSON object in it)')).length, 3);
  assert.equal(h.model.hits.filter((hit) => hit.prompt.includes('## Your last answer was not taken')).length, 3);

  // Every op of the run's own got its verdict on the second asking: none is left waiting.
  const ops = await h.prisma.wikiChangesetOp.findMany({
    where: { ownerId: h.ownerId, changeset: { jobId: fx.jobId } }, orderBy: { id: 'asc' }, select: { id: true, decision: true, verificationVerdict: true },
  });
  assert.equal(ops.length, 3);
  assert.deepEqual(ops.map((op) => [op.decision === 'verifying', op.verificationVerdict]), ops.map(() => [false, 'supported']));

  // Each op was asked twice, each time under a unit of its own: the first pass's is the op's id, the second's `<opId>#retry`.
  const requests = (await h.sql.query<{ unit: string; state: string; request: { prompt: string } }>(
    `SELECT "unit", "state", "request" FROM "wiki_model_request" WHERE "job_id" = $1 AND "step" = 'verify'`, [fx.jobId])).rows;
  assert.deepEqual(requests.map((row) => [row.unit, row.state]).sort(), ops.flatMap((op) => [[op.id, 'succeeded'], [`${op.id}#retry`, 'succeeded']]).sort());
  // The second asking is the first one's prompt and why its answer was not taken, in the words of the runner's second pass
  // (Go's wikiVerifyRetrySuffix, ported byte for byte): no entry is listed, so the op is no duplicate.
  for (const op of ops) {
    const first = requests.find((row) => row.unit === op.id)!.request.prompt;
    const again = requests.find((row) => row.unit === `${op.id}#retry`)!.request.prompt;
    assert.equal(again, first + wikiVerifyRetrySuffix('no JSON object in it', []));
  }

  // The report: the three verdicts and none left over, and every request a call, the second pass's included, each once.
  const report = (await runRow(h, fx.runId)).report as Record<string, unknown>;
  assert.deepEqual(report.verification, { verified: 3, failed: 0, waitingForNextRun: 0, adopted: { ops: 0, verified: 0, failed: 0 } });
  assert.equal((await callsOf(h, fx.jobId, ['verify'])).calls, 6);
  const calls = await callsOf(h, fx.jobId);
  assert.deepEqual(report.tokens, { input: calls.input, output: calls.output, calls: calls.calls });
});

// ── The documents step, with a plan the owner confirmed ────────────────────────────────────────

/**
 * A writer's answer to each of the documents' prompts (wiki-docs-build-job.pg.spec.ts's): every piece handed to the
 * merge adopted, every piece the write prompt lists cited in a sentence of its own with a verbatim quote, and the
 * overview citing the first footnote it was given.
 */
function writerAnswer(prompt: string): string {
  if (prompt.includes('the "merge"')) {
    const ids = [...prompt.matchAll(/^\[([A-Z]\d+)\] /gmu)].map(([, id]) => id);
    return `${ids.map((id) => `${id} | adopt | it is just what this section covers`).join('\n')}\nCurrent state:\n- the point of this section [${ids[0] ?? 'S1'}]\n`;
  }
  if (prompt.includes('(the overview, about')) return '### Overview\nThis document covers where a fixture takes its port from[F1].\n';
  if (prompt.includes('give the footnotes below their verbatim quotes')) return '';
  if (!prompt.includes('# Task: write the document')) return '?';
  const materials = prompt.split('## The materials you may use (cite only these, by the ids they have)\n')[1]?.split('\n\n## How to write')[0] ?? '';
  const sentences: string[] = [];
  const quotes: string[] = [];
  for (const block of materials.split(/\n(?=\[[A-Z]\d+\] )/u)) {
    const id = /^\[([A-Z]\d+)\] /u.exec(block)?.[1];
    if (!id) continue;
    const line = block.split('\n').slice(1).map((one) => one.trim()).find((one) => one.length >= 10 && !one.startsWith('```'));
    sentences.push(`This section rests on ${id} in one sentence[${id}]. `);
    if (line) quotes.push(`[${id}] "${Array.from(line).slice(0, 60).join('')}"`);
  }
  if (sentences.length === 0) return '### Conventions\nThis section covers only where the port comes from.\n';
  return `### This section\n${sentences.join('').trim()}\n\nQuotes:\n${quotes.join('\n')}\n`;
}

test('the documents step reads the confirmed plan through its read, and a section whose projects are { id, title } gets its material', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  // A project of the owner's whose coordinator heard the owner's words about the fixture's port.
  const coordinator = randomUUID();
  await h.sql.query(
    `INSERT INTO "session"("id","title","prompt","owner_id","creator_id","workspace_id","turn_state","dispatch_origin","updated_at")
     VALUES ($1,'the coordinator','p',$2,$2,$3,'IN_FLIGHT','USER',now())`,
    [coordinator, h.ownerId, fx.workspaceId],
  );
  const projectId = randomUUID();
  await h.sql.query(`INSERT INTO "project"("id","title","owner_id","coordinator_session_id","updated_at") VALUES ($1,'Fixture 端口',$2,$3,now())`, [projectId, h.ownerId, coordinator]);
  const spaceRow = await h.prisma.wikiSpace.findUniqueOrThrow({ where: { id: fx.spaceId }, select: { repoUrlNorm: true } });
  if (spaceRow.repoUrlNorm) {
    await h.sql.query(
      `INSERT INTO "project_codebase"("id","project_id","owner_id","canonical_repo_url","upstream_ref","integration_ref","ref_authority","updated_at")
       VALUES ($1,$2,$3,$4,'refs/heads/main','refs/heads/main','REMOTE',now())`,
      [randomUUID(), projectId, h.ownerId, `https://${spaceRow.repoUrlNorm}`],
    );
  }
  const WORDS = '以后 fixture 里不要写死端口，一律从 fixture 的返回值里取，别的测试也照这样做。';
  await h.sql.query(
    `INSERT INTO "conversation_turn"("id","session_id","seq","client_turn_id","content","status","kind","send_intent","created_at")
     VALUES ($1,$2,1,$3,$4,'ANSWERED','message','NEXT_TURN',now())`,
    [randomUUID(), coordinator, randomUUID(), WORDS],
  );
  // The plan its owner confirmed: one document, an overview and the conventions taken from that project. The plan
  // stores the project by its id; the run reads the plan through `WikiPlans.version`, which names it { id, title }.
  const empty = { docs: [], code: [], contracts: [], sessions: null };
  await h.prisma.wikiPlan.create({
    data: {
      spaceId: fx.spaceId, ownerId: h.ownerId, version: 1, status: 'confirmed', origin: 'owner', authorUserId: h.ownerId,
      confirmedByUserId: h.ownerId, confirmedAt: new Date(), docsMin: 1, docsMax: 10, gate: {},
      categories: [{ key: 'dev', title: 'Development', question: 'How it works', forAgents: true }],
      docs: {
        create: [{
          position: 0, category: 'dev', slug: 'testing', title: '测试约定', question: '测试的端口怎么取？',
          audience: ['新加入的开发者'], scopeIn: ['fixture 的端口'], lengthMin: 400, lengthMax: 4000,
          sections: {
            create: [
              { position: 0, key: 'overview', title: '总览', kind: 'overview', covers: '这篇讲测试的端口。', length: 300, sources: empty },
              {
                position: 1, key: 'ports', title: '端口', kind: 'conventions', covers: 'fixture 的端口从哪里来。', length: 400,
                sources: {
                  ...empty,
                  sessions: {
                    projects: [projectId], since: null, until: null, keywords: ['fixture'], anchorPaths: [],
                    entryKinds: [], topics: [], evidence: 'the owner on where a test takes its port',
                  },
                },
              },
            ],
          },
        }],
      },
    },
  });
  const view = await h.plans.version(h.ownerId, fx.spaceId, 1);
  assert.deepEqual(view.docs[0].sections[1].sources.sessions?.projects, [{ id: projectId, title: 'Fixture 端口' }], 'the read names the project { id, title }');

  const extract = extractor(fx, 2);
  h.model.answer = (hit) => (hit.prompt.includes('==== CASE FILE ====') ? extract(hit) : writerAnswer(hit.prompt));
  const page = pageOf(fx);
  h.maintenance.dossierPage = (async () => page) as unknown as WikiMaintenance['dossierPage'];
  const which = worker(h);
  await pass(h, which, async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state));

  const run = await runRow(h, fx.runId);
  assert.equal(run.outcome, 'succeeded', run.error ?? '');
  const docs = (run.report as { docs: Record<string, unknown> }).docs;
  assert.equal(docs.error, undefined, `the documents step: ${String(docs.error)}`);
  assert.equal(docs.planVersion, 1);
  assert.deepEqual(docs.sections, { written: 2, unchanged: 0, failed: 0 });
  // The conventions cite the owner's words, which only the condition's project finds.
  const footnotes = await h.sql.query<{ kind: string; quote: string | null }>(
    `SELECT f."kind", f."quote" FROM "wiki_doc_footnote" f JOIN "wiki_doc_sentence" t ON t."id" = f."sentence_id"
       JOIN "wiki_doc_section" x ON x."id" = t."section_id" JOIN "wiki_doc" d ON d."id" = x."doc_id" WHERE d."space_id" = $1`, [fx.spaceId]);
  assert.ok(footnotes.rows.some((note) => note.kind === 'turn' && (note.quote ?? '').includes('fixture')), JSON.stringify(footnotes.rows));
});

// ── The documents step's comparison, read by commit (2026-10-10) ──────────────────────────────

/** A commit of the spec's own, named for what it stands for. */
function commitNamed(name: string): string {
  return createHash('sha1').update(`the commit the documents spec calls ${name}`).digest('hex');
}

const C1 = commitNamed('c1');
const C2 = commitNamed('c2');
const C3 = commitNamed('c3');
/** A commit the snapshot does not reach: its sections are taken as changed, with no diff and no read. */
const FAR = commitNamed('far');
/** A commit origin/main changed nothing since: its diff is empty. */
const STILL = commitNamed('still');
const BIG = commitNamed('big');
/** The commit wiki_maintain_docs_test.go's documents were written at (`f.first`). */
const FIRST = commitNamed('first');
/** A commit origin/main has since renamed a file at, changing it too, and deleted another. */
const RENAMED = commitNamed('renamed');
const COMMIT_NAMES = new Map([
  [C1, 'c1'], [C2, 'c2'], [C3, 'c3'], [FAR, 'far'], [STILL, 'still'], [BIG, 'big'], [FIRST, 'first'], [RENAMED, 'renamed'], [REPO.sha, 'head'],
]);

function commitName(sha: string): string {
  return COMMIT_NAMES.get(sha) ?? sha;
}

/** One section's design document: `Part`, which its section takes, and the rest, which it does not. */
function partDoc(key: string, part: 'written' | 'moved', rest: 'written' | 'moved'): string {
  return `# ${key}\n\n## Part\n\n`
    + (part === 'written' ? `The part of ${key} as it was written at its commit.` : `The part of ${key} as origin/main has it now.`)
    + '\n\n## Rest\n\n'
    + (rest === 'written' ? `The rest of ${key} before origin/main moved.` : `The rest of ${key} after origin/main moved.`)
    + '\n';
}

/** A plan section of a comparison case: the commit it was written at, and the files its sources name. */
interface ComparedSection {
  key: string;
  sha: string;
  docs?: string[];
  /** The section of its design documents it takes: `Part` unless named; null for the whole document. */
  heading?: string | null;
  code?: string[];
  /** A file its written sentence cites in a footnote: a withdrawal of that path takes the sentence back. */
  cites?: string;
}

/** A comparison case: the plan, origin/main and the commits behind it, and what each diff names. */
interface ComparisonCase {
  docs: Array<{ slug: string; sections: ComparedSection[] }>;
  /** The files at origin/main: the snapshot's. */
  head: Record<string, string>;
  /** Sizes the snapshot's index gives, where they are not the text's. */
  sizes?: Record<string, number>;
  /** The files at each commit a section was written at, as a read there answers. */
  at: Record<string, Record<string, string>>;
  /** The commits the snapshot reaches. */
  commits: string[];
  diffs: NonNullable<RunnerPlay['diffs']>;
}

/** What a comparison case's run left: the documents' report, the withdrawal it asked for, what it wrote again, and its operations. */
interface ComparisonSeen {
  outcome: string | null;
  docs: Record<string, unknown>;
  withdrawals: unknown[];
  rewritten: string[];
  /** The versions the run's writes kept (docs.versions): `<slug>#<key> <reason> <whose job>`, sorted. */
  versions: string[];
  ops: Array<{ kind: string; sha: string; from: string; to: string; paths: string[]; createdAt: Date; endedAt: Date | null }>;
}

/**
 * Run a comparison case through a whole maintenance run: the plan confirmed, every section written at its commit
 * through the documents' own writer, no dossiers, and the runner answering at each commit what the case holds there.
 */
async function runComparison(h: Harness, which: ComparisonCase): Promise<ComparisonSeen> {
  await clearWork(h);
  const fx = await fixture(h, { wholeFile: true, snapshot: { files: which.head, commits: which.commits, sizes: which.sizes } });
  h.maintenance.dossierPage = (async () => ({ ...(pageOf(fx) as Record<string, unknown>), facts: 0, dossiers: [] })) as unknown as WikiMaintenance['dossierPage'];
  await h.prisma.wikiPlan.create({
    data: {
      spaceId: fx.spaceId, ownerId: h.ownerId, version: 1, status: 'confirmed', origin: 'owner', authorUserId: h.ownerId,
      confirmedByUserId: h.ownerId, confirmedAt: new Date(), docsMin: 1, docsMax: 10, gate: {},
      categories: [{ key: 'dev', title: 'Development', question: 'How it works', forAgents: true }],
      docs: {
        create: which.docs.map((doc, position) => ({
          position, category: 'dev', slug: doc.slug, title: doc.slug, question: `${doc.slug} 怎么工作？`,
          audience: ['新加入的开发者'], scopeIn: [doc.slug], lengthMin: 400, lengthMax: 4000,
          sections: {
            create: doc.sections.map((section, at) => ({
              position: at, key: section.key, title: section.key, kind: 'flow', covers: `${section.key} 讲什么。`, length: 400,
              sources: {
                docs: (section.docs ?? []).map((path) => ({ path, section: section.heading === undefined ? 'Part' : section.heading })),
                code: (section.code ?? []).map((path) => ({ path, symbols: [] })),
                contracts: [],
                sessions: null,
              },
            })),
          },
        })),
      },
    },
  });
  // Every section written at its own commit, through the writer a run writes with: one write a commit a document.
  const principal = wikiMaintainJobPrincipal(h.ownerId, fx.jobId);
  const writtenAt = new Map<string, string>();
  for (const doc of which.docs) {
    for (const sha of new Set(doc.sections.map((section) => section.sha))) {
      const sections = doc.sections.filter((section) => section.sha === sha);
      for (const section of sections) writtenAt.set(`${doc.slug}#${section.key}`, sha);
      await h.docs.write(principal, fx.spaceId, doc.slug, {
        planVersion: 1,
        repoSha: sha,
        model: MODEL,
        sections: sections.map((section) => ({
          key: section.key,
          materialSha256: '0'.repeat(64),
          markdown: section.cites ? `${section.key} 写在它的提交上，引用了一个文件[1]。` : `${section.key} 写在它的提交上。`,
          footnotes: section.cites
            ? [{ kind: 'design_doc', path: section.cites, sha, lines: { start: 3, end: 5 }, section: 'Part', quote: 'The part', verified: true }]
            : [],
        })),
      }, { reason: 'maintenance', jobId: fx.jobId });
    }
  }
  // The paths the run withdraws, as it asks the documents' writer to.
  const withdrawals: unknown[] = [];
  const withdrawPaths = h.docs.withdrawPaths;
  h.docs.withdrawPaths = (async (who, spaceId, body) => {
    withdrawals.push(body);
    return withdrawPaths.call(h.docs, who, spaceId, body);
  }) as WikiDocs['withdrawPaths'];
  h.model.answer = (hit) => writerAnswer(hit.prompt);
  try {
    await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), {
      filesAt: { ...which.at, [REPO.sha]: which.head },
      diffs: which.diffs,
    });
  } finally {
    h.docs.withdrawPaths = withdrawPaths;
  }
  const run = await runRow(h, fx.runId);
  const sections = await h.sql.query<{ slug: string; key: string; repo_sha: string }>(
    `SELECT d."slug", x."key", x."repo_sha" FROM "wiki_doc_section" x JOIN "wiki_doc" d ON d."id" = x."doc_id" WHERE d."space_id" = $1`,
    [fx.spaceId],
  );
  const ops = await h.sql.query<{ kind: string; input: Record<string, unknown>; created_at: Date; ended_at: Date | null }>(
    `SELECT "kind", "input", "created_at", "ended_at" FROM "wiki_repo_op" WHERE "job_id" = $1 ORDER BY "created_at", "id"`,
    [fx.jobId],
  );
  const versions = await h.sql.query<{ doc_slug: string; section_key: string; reason: string; job_id: string | null }>(
    `SELECT "doc_slug", "section_key", "reason", "job_id"::text FROM "wiki_doc_section_version" WHERE "space_id" = $1`,
    [fx.spaceId],
  );
  return {
    outcome: run.outcome,
    docs: (run.report as { docs?: Record<string, unknown> } | null)?.docs ?? {},
    withdrawals,
    // Written again: a section the run moved to the head, which it was not written at before.
    rewritten: sections.rows
      .filter((row) => row.repo_sha === REPO.sha && writtenAt.get(`${row.slug}#${row.key}`) !== REPO.sha)
      .map((row) => `${row.slug}#${row.key}`)
      .sort(),
    versions: versions.rows
      .map((row) => `${row.doc_slug}#${row.section_key} ${row.reason} ${row.job_id === fx.jobId ? 'this run' : String(row.job_id)}`)
      .sort(),
    ops: ops.rows.map((op) => ({
      kind: op.kind,
      sha: String(op.input.sha ?? ''),
      from: String(op.input.from ?? ''),
      to: String(op.input.to ?? ''),
      paths: (Array.isArray(op.input.items) ? (op.input.items as Array<{ path?: unknown }>) : []).map((item) => String(item.path ?? '')),
      createdAt: op.created_at,
      endedAt: op.ended_at,
    })),
  };
}

/** Each commit's reads, by its name: the files each operation asked for, in order. */
function readsByCommit(seen: ComparisonSeen): Record<string, string[][]> {
  const out: Record<string, string[][]> = {};
  for (const op of seen.ops) {
    if (op.kind !== 'read') continue;
    (out[commitName(op.sha)] ??= []).push([...op.paths].sort());
  }
  return out;
}

/** Every operation of the run asked only once the one before it had settled: none of them ran beside another. */
function assertOneAtATime(seen: ComparisonSeen): void {
  seen.ops.forEach((op, i) => {
    if (i === 0) return;
    const before = seen.ops[i - 1]!;
    assert.ok(
      before.endedAt !== null && op.createdAt.getTime() >= before.endedAt.getTime(),
      `operation ${i} (${op.kind}) was asked at ${op.createdAt.toISOString()}, before operation ${i - 1} (${before.kind}) settled at ${before.endedAt?.toISOString() ?? 'never'}`,
    );
  });
}

/**
 * The documents step's comparison as P10's rounds shape it, made small. Eleven written sections on three commits
 * have a file their commit's diff names: s1, s3, s4, s5, s9 and s11 with their part moved, so they are written
 * again, and the rest moved outside it. s12 has no file the diff names. Around them: u1 and u2 on a commit the
 * snapshot does not reach (taken as changed, with no diff and no read), e1 on a commit whose diff is empty, h1 at
 * the head and n1 citing no file. origin/main deleted docs/c1/gone.md, which s4 cites and a sentence of s2 cites
 * in a footnote, and renamed src/c2/old.go to src/c2/new.go under src/c2/, which s8 cites.
 */
const COMPARISON: ComparisonCase = {
  docs: [
    {
      slug: 'alpha',
      sections: [
        { key: 's1', sha: C1, docs: ['docs/c1/s1.md'] },
        { key: 's5', sha: C2, docs: ['docs/c2/s5.md'] },
        { key: 's9', sha: C3, docs: ['docs/c3/s9.md'] },
        { key: 'u1', sha: FAR, docs: ['docs/c1/s1.md'] },
        { key: 'e1', sha: STILL, docs: ['docs/still/e1.md'] },
      ],
    },
    {
      slug: 'beta',
      sections: [
        { key: 's2', sha: C1, docs: ['docs/c1/s2.md'], cites: 'docs/c1/gone.md' },
        { key: 's6', sha: C2, docs: ['docs/c2/s6.md'] },
        { key: 's10', sha: C3, docs: ['docs/c3/s10.md'] },
        { key: 'h1', sha: REPO.sha, docs: ['docs/head/h1.md'] },
        { key: 'n1', sha: C1 },
      ],
    },
    {
      slug: 'gamma',
      sections: [
        { key: 's3', sha: C1, docs: ['docs/c1/s3.md'] },
        { key: 's4', sha: C1, docs: ['docs/c1/s4.md', 'docs/c1/gone.md'] },
        { key: 's7', sha: C2, docs: ['docs/c2/s7.md'] },
        { key: 's8', sha: C2, docs: ['docs/c2/s8.md'], code: ['src/c2/'] },
        { key: 's11', sha: C3, docs: ['docs/c3/s11.md'] },
        { key: 's12', sha: C3, docs: ['docs/c3/s12.md'] },
        { key: 'u2', sha: FAR, docs: ['docs/c3/s9.md'] },
      ],
    },
  ],
  head: {
    'docs/c1/s1.md': partDoc('s1', 'moved', 'written'),
    'docs/c1/s2.md': partDoc('s2', 'written', 'moved'),
    'docs/c1/s3.md': partDoc('s3', 'moved', 'written'),
    'docs/c1/s4.md': partDoc('s4', 'moved', 'written'),
    'docs/c2/s5.md': partDoc('s5', 'moved', 'written'),
    'docs/c2/s6.md': partDoc('s6', 'written', 'moved'),
    'docs/c2/s7.md': partDoc('s7', 'written', 'moved'),
    'docs/c2/s8.md': partDoc('s8', 'written', 'moved'),
    'docs/c3/s9.md': partDoc('s9', 'moved', 'written'),
    'docs/c3/s10.md': partDoc('s10', 'written', 'moved'),
    'docs/c3/s11.md': partDoc('s11', 'moved', 'written'),
    'docs/c3/s12.md': partDoc('s12', 'written', 'written'),
    'docs/still/e1.md': partDoc('e1', 'written', 'written'),
    'docs/head/h1.md': partDoc('h1', 'written', 'written'),
    'src/c2/new.go': 'package c2\n',
    'src/unrelated.go': 'package unrelated\n',
  },
  at: {
    [C1]: {
      'docs/c1/s1.md': partDoc('s1', 'written', 'written'),
      'docs/c1/s2.md': partDoc('s2', 'written', 'written'),
      'docs/c1/s3.md': partDoc('s3', 'written', 'written'),
      'docs/c1/s4.md': partDoc('s4', 'written', 'written'),
      'docs/c1/gone.md': partDoc('gone', 'written', 'written'),
    },
    [C2]: {
      'docs/c2/s5.md': partDoc('s5', 'written', 'written'),
      'docs/c2/s6.md': partDoc('s6', 'written', 'written'),
      'docs/c2/s7.md': partDoc('s7', 'written', 'written'),
      'docs/c2/s8.md': partDoc('s8', 'written', 'written'),
      'src/c2/old.go': 'package c2\n',
    },
    [C3]: {
      'docs/c3/s9.md': partDoc('s9', 'written', 'written'),
      'docs/c3/s10.md': partDoc('s10', 'written', 'written'),
      'docs/c3/s11.md': partDoc('s11', 'written', 'written'),
      'docs/c3/s12.md': partDoc('s12', 'written', 'written'),
    },
  },
  commits: [C1, C2, C3, STILL, REPO.sha],
  diffs: {
    [C1]: {
      files: [
        { status: 'M', path: 'docs/c1/s1.md' },
        { status: 'M', path: 'docs/c1/s2.md' },
        { status: 'M', path: 'docs/c1/s3.md' },
        { status: 'M', path: 'docs/c1/s4.md' },
        { status: 'D', path: 'docs/c1/gone.md' },
        { status: 'M', path: 'src/unrelated.go' },
      ],
      docs: [],
    },
    [C2]: {
      files: [
        { status: 'M', path: 'docs/c2/s5.md' },
        { status: 'M', path: 'docs/c2/s6.md' },
        { status: 'M', path: 'docs/c2/s7.md' },
        { status: 'M', path: 'docs/c2/s8.md' },
        // The runner's diff operation names a rename's old path `from` and its new one `path`.
        { status: 'R100', from: 'src/c2/old.go', path: 'src/c2/new.go' },
      ],
      docs: [],
    },
    [C3]: {
      files: [
        { status: 'M', path: 'docs/c3/s9.md' },
        { status: 'M', path: 'docs/c3/s10.md' },
        { status: 'M', path: 'docs/c3/s11.md' },
      ],
      docs: [],
    },
    [STILL]: { files: [], docs: [] },
  },
};

/** The comparison case's one run, which the two cases below read: what it wrote, and how it read. */
let comparisonSeen: Promise<ComparisonSeen> | undefined;

test('the documents step writes again the same sections and withdraws the same paths when it reads by commit, one diff a commit', { skip }, async (t) => {
  const h = await boot();
  comparisonSeen ??= runComparison(h, COMPARISON);
  const seen = await comparisonSeen;
  t.diagnostic(`written again: ${seen.rewritten.join(', ')}`);
  t.diagnostic(`withdrawn: ${JSON.stringify(seen.withdrawals)}`);
  t.diagnostic(`docs report: ${JSON.stringify({ affected: seen.docs.affected, withdrawn: seen.docs.withdrawn, sections: seen.docs.sections, error: seen.docs.error ?? null })}`);
  assert.equal(seen.outcome, 'succeeded');
  assert.equal(seen.docs.error, undefined, `the documents step: ${String(seen.docs.error)}`);
  // The sections whose part moved, and the two on a commit the snapshot does not reach, are changed by the
  // repository; s2 is stale once the sentence citing the deleted file is withdrawn. Nothing else is written again.
  assert.deepEqual(
    seen.rewritten,
    ['alpha#s1', 'alpha#s5', 'alpha#s9', 'alpha#u1', 'beta#s2', 'gamma#s11', 'gamma#s3', 'gamma#s4', 'gamma#u2'],
  );
  assert.deepEqual(seen.docs.affected, { byEntries: 0, byRepo: 8, stale: 1, unwritten: 0, total: 9 });
  assert.deepEqual(seen.docs.sections, { written: 9, unchanged: 0, failed: 0 });
  // Every section it wrote again kept the one it replaced, as replaced by this maintenance run (docs.versions); the
  // writes that put them there first replaced nothing and kept nothing.
  assert.deepEqual(seen.versions, seen.rewritten.map((at) => `${at} maintenance this run`));
  assert.deepEqual(seen.docs.withdrawn, { paths: 2, sentences: 1 });
  assert.deepEqual(seen.withdrawals, [{
    repoSha: REPO.sha,
    paths: [
      { path: 'docs/c1/gone.md', change: 'deleted' },
      // A rename by its old path, where the file went as `to` — the runner's `wikiGitChanges` (2026-10-10). Until then the
      // server withdrew the diff's `path`, where the file went, `to` where it came from.
      { path: 'src/c2/old.go', change: 'renamed', to: 'src/c2/new.go' },
    ],
  }]);
  // One diff a commit the snapshot reaches, in the order of their shas; none at the head and none for the commit the
  // snapshot does not reach.
  assert.deepEqual(
    seen.ops.filter((op) => op.kind === 'diff').map((op) => `${commitName(op.from)}..${commitName(op.to)}`),
    [C1, C2, C3, STILL].sort().map((sha) => `${commitName(sha)}..head`),
  );
});

test('the documents step reads the files it compares with one read a commit and one at the head, not one a section at each end', { skip }, async (t) => {
  const h = await boot();
  comparisonSeen ??= runComparison(h, COMPARISON);
  const seen = await comparisonSeen;
  const reads = readsByCommit(seen);
  t.diagnostic(`read operations: ${seen.ops.filter((op) => op.kind === 'read').length} — `
    + Object.entries(reads).map(([commit, packs]) => `${commit} ${packs.length} (${packs.map((pack) => pack.length).join('+')} files)`).join(', '));
  t.diagnostic(`every operation, in order: ${seen.ops.map((op) => (op.kind === 'diff' ? `diff ${commitName(op.from)}` : op.kind === 'read' ? `read ${commitName(op.sha)}×${op.paths.length}` : op.kind)).join(', ')}`);
  // Eleven sections on three commits: each commit's files in one read there, every file at the head in one read
  // there. s12's file is not in its commit's diff, and the directory has nothing to read. The deleted file is read at
  // c1, where it still is, as the runner reads it there; the head does not have it.
  assert.deepEqual(reads, {
    c1: [['docs/c1/gone.md', 'docs/c1/s1.md', 'docs/c1/s2.md', 'docs/c1/s3.md', 'docs/c1/s4.md']],
    c2: [['docs/c2/s5.md', 'docs/c2/s6.md', 'docs/c2/s7.md', 'docs/c2/s8.md']],
    c3: [['docs/c3/s10.md', 'docs/c3/s11.md', 'docs/c3/s9.md']],
    head: [[
      'docs/c1/s1.md', 'docs/c1/s2.md', 'docs/c1/s3.md', 'docs/c1/s4.md',
      'docs/c2/s5.md', 'docs/c2/s6.md', 'docs/c2/s7.md', 'docs/c2/s8.md',
      'docs/c3/s10.md', 'docs/c3/s11.md', 'docs/c3/s9.md',
    ]],
  });
  assertOneAtATime(seen);
});

test('a commit whose files pass operationBytes is read in the fewest operations the limit allows, at the commit and at the head', { skip }, async (t) => {
  const h = await boot();
  const keys = ['p1', 'p2', 'p3', 'p4', 'p5'];
  // Two of these fit in one operation and three do not; the snapshot's sizes are what a read is packed by.
  const size = Math.floor((WIKI_REPO_OPS.operationBytes * 3) / 8);
  assert.ok(size <= WIKI_REPO_OPS.wholeFileBytes && 2 * size <= WIKI_REPO_OPS.operationBytes && 3 * size > WIKI_REPO_OPS.operationBytes);
  const path = (key: string): string => `docs/big/${key}.md`;
  const seen = await runComparison(h, {
    docs: [{ slug: 'delta', sections: keys.map((key) => ({ key, sha: BIG, docs: [path(key)] })) }],
    head: Object.fromEntries(keys.map((key) => [path(key), partDoc(key, 'written', 'moved')])),
    sizes: Object.fromEntries(keys.map((key) => [path(key), size])),
    at: { [BIG]: Object.fromEntries(keys.map((key) => [path(key), partDoc(key, 'written', 'written')])) },
    commits: [BIG, REPO.sha],
    diffs: { [BIG]: { files: keys.map((key) => ({ status: 'M', path: path(key) })), docs: [] } },
  });
  const reads = readsByCommit(seen);
  t.diagnostic(`read operations: ${Object.entries(reads).map(([commit, packs]) => `${commit} ${packs.length} (${packs.map((pack) => pack.length).join('+')} files)`).join(', ')}`);
  assert.equal(seen.outcome, 'succeeded');
  assert.deepEqual(seen.docs.affected, { byEntries: 0, byRepo: 0, stale: 0, unwritten: 0, total: 0 }, 'only the rest of each file moved');
  assert.deepEqual(reads, {
    big: [[path('p1'), path('p2')], [path('p3'), path('p4')], [path('p5')]],
    head: [[path('p1'), path('p2')], [path('p3'), path('p4')], [path('p5')]],
  });
  assertOneAtATime(seen);
});

// ── A rename and a deletion, as the runner's comparison takes them (2026-10-10) ───────────────

/** What a comparison case's run left, as its diagnostics say it: what it wrote again, withdrew and read. */
function diagnoseComparison(t: { diagnostic: (message: string) => void }, seen: ComparisonSeen): void {
  t.diagnostic(`written again: ${seen.rewritten.join(', ')}`);
  t.diagnostic(`withdrawn: ${JSON.stringify(seen.withdrawals)}`);
  t.diagnostic(`docs report: ${JSON.stringify({ affected: seen.docs.affected, withdrawn: seen.docs.withdrawn, sections: seen.docs.sections, error: seen.docs.error ?? null })}`);
  t.diagnostic(`reads: ${JSON.stringify(readsByCommit(seen))}`);
}

const RUNNER_DESIGN_BEFORE = '# Runner 设计\n\n## 1. 传输\n\nrunner 通过出站 HTTP 轮询服务器，不需要入站端口。\n\n## 2. 投递\n\n一轮 turn 先落库再投递，至少投递一次。\n';
const RUNNER_DESIGN_AFTER = '# Runner 设计\n\n## 1. 传输\n\nrunner 通过出站 HTTP 轮询服务器，不需要入站端口。\n\n## 2. 投递\n\n一轮 turn 先落库再投递，至少投递一次，按 turn id 幂等。\n';
const RUNNER_DISPATCH = '# 派发\n\n## 概要\n\n讲派发怎么把会话交给 runner。\n';

/**
 * The repository's half of wiki_maintain_docs_test.go's TestWikiMaintainWritesOnlyTheSectionsItsEntriesAndOriginMainTouched,
 * its files and sections as they are there: the documents were written at the first commit, and origin/main has since
 * changed the design document's section 2 (section 1 is as it was), deleted docs/old.md and renamed docs/moved.md to
 * docs/dispatch.md, unchanged — the names its diff gives, in git's order. s3 cites only the deleted file and s4 only the
 * renamed one's old path, each with a sentence that cites it in a footnote. The Go test's s5 is its entries' to write,
 * not the repository's, and has no place here.
 */
test('a section citing only a renamed file\'s old path, and one citing a deleted file, are the repository\'s, and the rename is withdrawn by its old path, as the runner has them', { skip }, async (t) => {
  const h = await boot();
  const seen = await runComparison(h, {
    docs: [{
      slug: 'runner',
      sections: [
        { key: 's1', sha: FIRST, docs: ['docs/design.md'], heading: '1. 传输' },
        { key: 's2', sha: FIRST, docs: ['docs/design.md'], heading: '2. 投递' },
        { key: 's3', sha: FIRST, docs: ['docs/old.md'], heading: null, cites: 'docs/old.md' },
        { key: 's4', sha: FIRST, docs: ['docs/moved.md'], heading: null, cites: 'docs/moved.md' },
      ],
    }],
    head: { 'docs/design.md': RUNNER_DESIGN_AFTER, 'docs/dispatch.md': RUNNER_DISPATCH },
    at: {
      [FIRST]: {
        'docs/design.md': RUNNER_DESIGN_BEFORE,
        'docs/old.md': '# 旧设计\n\n## 概要\n\n这份文档讲旧的领取方式。\n',
        'docs/moved.md': RUNNER_DISPATCH,
      },
    },
    commits: [FIRST, REPO.sha],
    diffs: {
      [FIRST]: {
        files: [
          { status: 'M', path: 'docs/design.md' },
          { status: 'R100', from: 'docs/moved.md', path: 'docs/dispatch.md' },
          { status: 'D', path: 'docs/old.md' },
        ],
        docs: ['docs/dispatch.md'],
      },
    },
  });
  diagnoseComparison(t, seen);
  assert.equal(seen.outcome, 'succeeded');
  assert.equal(seen.docs.error, undefined, `the documents step: ${String(seen.docs.error)}`);
  // The Go test's: s2, s3 and s4 by the repository (it writes s5 too, by its entries) — not s1, whose section did not
  // change. s3 and s4 are the repository's, not stale: their file was at their commit and is not at the head.
  assert.deepEqual(seen.rewritten, ['runner#s2', 'runner#s3', 'runner#s4']);
  assert.deepEqual(seen.docs.affected, { byEntries: 0, byRepo: 3, stale: 0, unwritten: 0, total: 3 });
  // Withdrawn once, at the head, deleted and renamed as git says: the Go test's
  // [{"change":"renamed","path":"docs/moved.md","to":"docs/dispatch.md"},{"change":"deleted","path":"docs/old.md"}].
  assert.deepEqual(seen.withdrawals, [{
    repoSha: REPO.sha,
    paths: [
      { path: 'docs/moved.md', change: 'renamed', to: 'docs/dispatch.md' },
      { path: 'docs/old.md', change: 'deleted' },
    ],
  }]);
  assert.deepEqual(seen.docs.withdrawn, { paths: 2, sentences: 2 });
  // The deleted file and the renamed one's old path are read at the first commit, where they still are, in its one
  // read; the head has neither, and its one read is the design document.
  assert.deepEqual(readsByCommit(seen), {
    first: [['docs/design.md', 'docs/moved.md', 'docs/old.md']],
    head: [['docs/design.md']],
  });
  assertOneAtATime(seen);
});

test('a rename that changed the file as well, and a deleted file no sentence cites: either end\'s section and the deleted file\'s are the repository\'s, and only the old path is withdrawn', { skip }, async (t) => {
  const h = await boot();
  const seen = await runComparison(h, {
    docs: [{
      slug: 'epsilon',
      sections: [
        { key: 'm1', sha: RENAMED, code: ['src/m/old.go'] },
        { key: 'm2', sha: RENAMED, code: ['src/m/new.go'] },
        { key: 'd1', sha: RENAMED, docs: ['docs/d/gone.md'] },
      ],
    }],
    head: {
      'src/m/new.go': 'package m\n\n// Serve answers the port the runner polls, and its health check.\nfunc Serve() {}\n\n'
        + '// Port is the port Serve answers.\nfunc Port() int { return 9000 }\n\n// Close stops answering.\nfunc Close() {}\n',
    },
    at: {
      [RENAMED]: {
        'src/m/old.go': 'package m\n\n// Serve answers the port the runner polls.\nfunc Serve() {}\n\n'
          + '// Port is the port Serve answers.\nfunc Port() int { return 9000 }\n\n// Close stops answering.\nfunc Close() {}\n',
        'docs/d/gone.md': partDoc('d1', 'written', 'written'),
      },
    },
    commits: [RENAMED, REPO.sha],
    diffs: {
      [RENAMED]: {
        files: [
          { status: 'D', path: 'docs/d/gone.md' },
          // Changed as it moved: git still pairs the two ends, 67% alike (`git diff --name-status -M` on these two texts).
          { status: 'R067', from: 'src/m/old.go', path: 'src/m/new.go' },
        ],
        docs: [],
      },
    },
  });
  diagnoseComparison(t, seen);
  assert.equal(seen.outcome, 'succeeded');
  assert.equal(seen.docs.error, undefined, `the documents step: ${String(seen.docs.error)}`);
  // m1's file was at its commit, under its old path, and is not at the head under it; m2's was not at its commit and is
  // at the head; d1's was at its commit and is gone. No sentence cites any of them, so none is stale.
  assert.deepEqual(seen.rewritten, ['epsilon#d1', 'epsilon#m1', 'epsilon#m2']);
  assert.deepEqual(seen.docs.affected, { byEntries: 0, byRepo: 3, stale: 0, unwritten: 0, total: 3 });
  assert.deepEqual(seen.withdrawals, [{
    repoSha: REPO.sha,
    paths: [
      { path: 'docs/d/gone.md', change: 'deleted' },
      { path: 'src/m/old.go', change: 'renamed', to: 'src/m/new.go' },
    ],
  }]);
  assert.deepEqual(seen.docs.withdrawn, { paths: 2, sentences: 0 });
  // At the commit, the deleted file and the old path, as they were there; at the head, the new path.
  assert.deepEqual(readsByCommit(seen), {
    renamed: [['docs/d/gone.md', 'src/m/old.go']],
    head: [['src/m/new.go']],
  });
  assertOneAtATime(seen);
});

// ── The plan proposal (2026-10-09, run 28ea4f5c) ──────────────────────────────────────────────

/**
 * What the runner's check of a proposal and the server's are both held to (wiki_maintain_proposal_fixture_test.go,
 * wiki-maintain-proposal-golden.spec.ts). Its first case is production's: docs/wiki-comment-to-session-design.md
 * as origin/main held it at fadc587b0, and an answer naming two of its sections as the proposal prompt lists them.
 */
const PROPOSAL_FIXTURE = JSON.parse(readFileSync(join(__dirname, '../../../shared/src/wiki-maintain-proposal.fixture.json'), 'utf8')) as {
  files: Record<string, string>;
  cases: Array<{ name: string; answer: string }>;
};

test('a proposal naming a new design document\'s sections as its prompt lists them, `##` and all, is checked in the document as the runner checks it, and stored', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const DOC = 'docs/wiki-comment-to-session-design.md';
  const text = PROPOSAL_FIXTURE.files[DOC];
  const production = PROPOSAL_FIXTURE.cases[0];
  assert.match(production.name, /^production/u);
  // The commit the plan's references were checked at: origin/main reaches it, and the document landed after it.
  const base = createHash('sha1').update('the commit the plan was checked at').digest('hex');
  const fx = await fixture(h, { snapshot: { files: { [DOC]: text }, commits: [base, REPO.sha] } });
  // No dossiers: the run goes through to the documents step, where the proposal is.
  h.maintenance.dossierPage = (async () => ({ ...(pageOf(fx) as Record<string, unknown>), facts: 0, dossiers: [] })) as unknown as WikiMaintenance['dossierPage'];
  const empty = { docs: [], code: [], contracts: [], sessions: null };
  await h.prisma.wikiPlan.create({
    data: {
      spaceId: fx.spaceId, ownerId: h.ownerId, version: 1, status: 'confirmed', origin: 'owner', authorUserId: h.ownerId,
      confirmedByUserId: h.ownerId, confirmedAt: new Date(), docsMin: 1, docsMax: 10, gate: {},
      repoSha: base, repoCheck: { sha: base, checked: 0, missing: [] },
      categories: [{ key: 'dev', title: 'Development', question: 'How it works', forAgents: true }],
      docs: {
        create: [{
          position: 0, category: 'dev', slug: 'wiki-pipeline', title: 'Wiki 流水线', question: 'wiki 怎么维护？',
          audience: ['新加入的开发者'], scopeIn: ['维护'], lengthMin: 400, lengthMax: 4000,
          sections: {
            create: [
              { position: 0, key: 'overview', title: '总览', kind: 'overview', covers: '这篇讲 wiki 怎么维护。', length: 300, sources: empty },
              { position: 1, key: 'main', title: '入口', kind: 'flow', covers: 'main 做什么。', length: 400, sources: { ...empty, code: [{ path: 'src/app.go', symbols: ['main'] }] } },
            ],
          },
        }],
      },
    },
  });
  // Automatic: the run takes its own proposal, and its report says which version that made.
  await h.prisma.$executeRaw`UPDATE "wiki_space" SET "settings" = "settings" || '{"reviewMode":"automatic"}'::jsonb WHERE "id" = ${fx.spaceId}::uuid`;
  const prompts: string[] = [];
  h.model.answer = (hit) => {
    if (!hit.prompt.includes("# Task: the maintenance run's proposed change to the plan")) return writerAnswer(hit.prompt);
    prompts.push(hit.prompt);
    return production.answer;
  };
  const which = worker(h);
  await pass(h, which, async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), {
    files: { [DOC]: text },
    diff: { files: [{ status: 'A', path: DOC }], docs: [DOC] },
  });

  const run = await runRow(h, fx.runId);
  assert.equal(run.outcome, 'succeeded', run.error ?? '');
  const docs = (run.report as { docs: { unplaced: unknown; proposal: Record<string, unknown> | null; planConfirmed?: number[] } }).docs;
  assert.deepEqual(docs.unplaced, { designDocs: 1, entries: 0 }, 'the document is new on origin/main, and no section cites it');
  // The model was shown the document's sections with their `##`, and named two of them that way.
  assert.match(prompts[0] ?? '', /Sections: [^\n]*## 4\. wiki 怎么跟上; [^\n]*## 12\. 现在的缺口一起补（owner 10-09）; /u);
  assert.deepEqual(
    { outcome: docs.proposal?.outcome, rounds: docs.proposal?.rounds, error: docs.proposal?.error ?? null },
    { outcome: 'proposed', rounds: 1, error: null },
    'the proposal passes the check in its first round, as it does on the runner',
  );
  const stored = await h.prisma.wikiPlanProposal.findMany({ where: { ownerId: h.ownerId, spaceId: fx.spaceId } });
  assert.equal(stored.length, 1);
  assert.equal(stored[0].authorJobId, fx.jobId);
  assert.deepEqual([stored[0].status, docs.planConfirmed], ['accepted', [2]]);
  const sections = (stored[0].change as { doc: { sections: Array<{ sources: { docs: unknown } }> } }).doc.sections;
  assert.deepEqual(sections.slice(-2).map((section) => section.sources.docs), [
    [{ path: DOC, section: '## 4. wiki 怎么跟上' }],
    [{ path: DOC, section: '## 12. 现在的缺口一起补（owner 10-09）' }],
  ], 'the two new sections cite the document\'s sections as the model named them');
});

test('a proposal naming a document\'s slug as its topic is refused by the run\'s own check with the space\'s topics listed, and the next round names one of them', { skip }, async () => {
  // Canary, 2026-10-10 (3b2bd5f2): the run's check let «wiki-maintenance», a document's slug, through as a section's
  // topic, and the gate refused it in the last round with no topic to name instead; on 10-09 (54755b7b) two rounds
  // running named the same made-up topics. The model here names a topic only from a list it was given, as a retry can.
  const h = await boot();
  await clearWork(h);
  const DOC = 'docs/wiki-comment-to-session-design.md';
  const text = PROPOSAL_FIXTURE.files[DOC];
  const base = createHash('sha1').update('the commit the plan was checked at').digest('hex');
  const fx = await fixture(h, { snapshot: { files: { [DOC]: text }, commits: [base, REPO.sha] } });
  h.maintenance.dossierPage = (async () => ({ ...(pageOf(fx) as Record<string, unknown>), facts: 0, dossiers: [] })) as unknown as WikiMaintenance['dossierPage'];
  await h.prisma.wikiTopic.createMany({
    data: [
      { ownerId: h.ownerId, spaceId: fx.spaceId, slug: 'wiki', title: 'Wiki', createdAt: new Date('2026-09-01T00:00:00Z') },
      { ownerId: h.ownerId, spaceId: fx.spaceId, slug: 'sessions', title: '会话', createdAt: new Date('2026-09-02T00:00:00Z') },
    ],
  });
  const empty = { docs: [], code: [], contracts: [], sessions: null };
  await h.prisma.wikiPlan.create({
    data: {
      spaceId: fx.spaceId, ownerId: h.ownerId, version: 1, status: 'confirmed', origin: 'owner', authorUserId: h.ownerId,
      confirmedByUserId: h.ownerId, confirmedAt: new Date(), docsMin: 1, docsMax: 10, gate: {},
      repoSha: base, repoCheck: { sha: base, checked: 0, missing: [] },
      categories: [{ key: 'dev', title: 'Development', question: 'How it works', forAgents: true }],
      docs: {
        create: [{
          position: 0, category: 'dev', slug: 'wiki-pipeline', title: 'Wiki 流水线', question: 'wiki 怎么维护？',
          audience: ['新加入的开发者'], scopeIn: ['维护'], lengthMin: 400, lengthMax: 4000,
          sections: { create: [{ position: 0, key: 'overview', title: '总览', kind: 'overview', covers: '这篇讲 wiki 怎么维护。', length: 300, sources: empty }] },
        }],
      },
    },
  });
  const answerNaming = (topic: string): string => 'Into: wiki-pipeline\nReason: the pitfalls hit when a comment starts a change have no section in the plan.\nUses: K1\n'
    + '### 1. Pitfalls of a change a comment starts | pitfalls | 300\nCovers: the pitfalls hit when a comment starts a change.\n'
    + `- Sessions: keywords comment, change; kind pitfall; topics ${topic}; look for: the owner's words saying what went wrong when a comment started a change\n`;
  const prompts: string[] = [];
  h.model.answer = (hit) => {
    if (!hit.prompt.includes("# Task: the maintenance run's proposed change to the plan")) return writerAnswer(hit.prompt);
    prompts.push(hit.prompt);
    const listed = /Existing topics \(slug «name» · active entries\): ([a-z0-9-]+) «/u.exec(hit.prompt);
    return answerNaming(listed?.[1] ?? 'wiki-pipeline');
  };
  const which = worker(h);
  await pass(h, which, async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), {
    files: { [DOC]: text },
    diff: { files: [{ status: 'A', path: DOC }], docs: [DOC] },
  });

  const run = await runRow(h, fx.runId);
  assert.equal(run.outcome, 'succeeded', run.error ?? '');
  const docs = (run.report as { docs: { proposal: Record<string, unknown> | null } }).docs;
  assert.deepEqual(
    { outcome: docs.proposal?.outcome, rounds: docs.proposal?.rounds, error: docs.proposal?.error ?? null },
    { outcome: 'proposed', rounds: 2, error: null },
    'the second round names a topic of the space, and the proposal is stored',
  );
  assert.equal(prompts.length, 2);
  // Round 1 was refused here, before the gate saw it: by its section, with the space's topics as the gate lists them.
  assert.ok(
    prompts[1].includes('\n- section 1: "wiki-pipeline" is not a topic of this space: Existing topics (slug «name» · active entries): wiki «Wiki» · 0; sessions «会话» · 0\n'),
    `round 2 was told: ${prompts[1].slice(prompts[1].indexOf('## The last answer had these problems'))}`,
  );
  assert.ok(!prompts[1].includes('change.doc.'), 'the gate refused nothing: the run\'s own check found it first');
  const stored = await h.prisma.wikiPlanProposal.findMany({ where: { ownerId: h.ownerId, spaceId: fx.spaceId } });
  assert.equal(stored.length, 1);
  const sections = (stored[0].change as { doc: { sections: Array<{ sources: { sessions: { topics: string[] } | null } }> } }).doc.sections;
  assert.deepEqual(sections[sections.length - 1].sources.sessions?.topics, ['wiki']);
});

// ── The anchors of a page: every entry keeps its own checks ─────────────────────────────────────

/**
 * The fake repository the anchor step is checked against: one file, one reachable commit, and a
 * region hash derived from the symbol's name — different symbols hash differently, which is what
 * tells one entry's symbol check from another's.
 */
const ANCHOR_REPO = {
  file: 'src/app.go',
  commit: createHash('sha1').update('the commit the spec keeps').digest('hex'),
  regionOf: (symbol: string): string => createHash('sha256').update(`region of ${symbol}`).digest('hex'),
};

/** What the runner answers for one anchor of the anchors op, checking it against ANCHOR_REPO. */
function checkAnchorAgainstRepo(anchor: Record<string, unknown>): Record<string, unknown> {
  if (anchor.type === 'path') {
    return { ...anchor, state: anchor.path === ANCHOR_REPO.file ? 'verified' : 'missing' };
  }
  if (anchor.type === 'commit') {
    return { ...anchor, state: anchor.sha === ANCHOR_REPO.commit ? 'verified' : 'missing' };
  }
  return { ...anchor, state: 'verified', regionSha256: ANCHOR_REPO.regionOf(String(anchor.symbol ?? '')) };
}

test('the anchors step records each entry\'s checks on its own anchors — a page of entries is never one entry', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  // No dossiers: the run proposes nothing, and the anchors step is what this case is about.
  h.maintenance.dossierPage = (async () => ({ ...(pageOf(fx) as Record<string, unknown>), facts: 0, dossiers: [] })) as unknown as WikiMaintenance['dossierPage'];
  // Two live entries whose anchors collide on the per-entry index: each has a path, a symbol and a
  // commit at indexes 0, 1 and 2. The first entry's symbol names no baseline: its first check adopts
  // the region the check found, so a verdict laid on the wrong entry's symbol would stick as a
  // wrong baseline.
  const serveBaseline = createHash('sha256').update('the baseline the serve anchor names').digest('hex');
  const goneCommit = createHash('sha1').update('a commit the repository never held').digest('hex');
  const first = '00000000-0000-4000-8000-000000000001';
  const second = '00000000-0000-4000-8000-000000000002';
  await h.prisma.wikiEntry.create({
    data: {
      id: first, ownerId: h.ownerId, spaceId: fx.spaceId, kind: 'concept', title: 'the kept entry', summary: 'a live entry',
      status: 'active', trust: 'auto', currentRevision: 1, fields: { definition: 'x', boundaries: 'y' }, topics: [],
      anchors: [
        { type: 'path', path: ANCHOR_REPO.file },
        { type: 'symbol', path: ANCHOR_REPO.file, symbol: 'main' },
        { type: 'commit', sha: ANCHOR_REPO.commit },
      ],
    },
  });
  await h.prisma.wikiEntry.create({
    data: {
      id: second, ownerId: h.ownerId, spaceId: fx.spaceId, kind: 'concept', title: 'the broken entry', summary: 'a live entry',
      status: 'active', trust: 'auto', currentRevision: 1, fields: { definition: 'x', boundaries: 'y' }, topics: [],
      anchors: [
        { type: 'path', path: 'src/gone.go' },
        { type: 'symbol', path: ANCHOR_REPO.file, symbol: 'serve', regionSha256: serveBaseline },
        { type: 'commit', sha: goneCommit },
      ],
    },
  });

  const which = worker(h);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded' || (await jobOf(h, fx.jobId)).state === 'failed',
    { checkAnchor: checkAnchorAgainstRepo });

  // The job succeeds: every reported check names the anchor it belongs to, so nothing is refused.
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', `the anchors step must not fail: ${job.error ?? ''}`);

  const kept = await h.prisma.wikiEntry.findFirstOrThrow({ where: { id: first } });
  const keptAnchors = kept.anchors as Array<Record<string, unknown> & { check?: Record<string, unknown> }>;
  assert.equal(keptAnchors[0]!.check?.state, 'verified', 'the kept entry\'s path holds');
  assert.equal(keptAnchors[1]!.check?.state, 'verified', 'the kept entry\'s symbol is found');
  assert.equal(keptAnchors[1]!.check?.regionSha256, ANCHOR_REPO.regionOf('main'), 'the kept entry\'s symbol check is its own');
  assert.equal(keptAnchors[1]!.check?.baselineSha256, ANCHOR_REPO.regionOf('main'), 'the baseline the first check adopts is its own region');
  assert.equal(keptAnchors[2]!.check?.state, 'verified', 'the kept entry\'s commit is reachable');
  assert.equal(kept.anchorState, 'verified');
  assert.equal(kept.challenged, false, 'a fully verified entry draws no challenge');

  const broken = await h.prisma.wikiEntry.findFirstOrThrow({ where: { id: second } });
  const brokenAnchors = broken.anchors as Array<Record<string, unknown> & { check?: Record<string, unknown> }>;
  assert.equal(brokenAnchors[0]!.check?.state, 'missing', 'the gone path is missing');
  assert.equal(brokenAnchors[1]!.check?.state, 'changed', 'the serve symbol\'s region moved against its own baseline');
  assert.equal(brokenAnchors[1]!.check?.regionSha256, ANCHOR_REPO.regionOf('serve'), 'the changed check carries the region its own symbol holds now');
  assert.equal(brokenAnchors[1]!.check?.baselineSha256, undefined, 'an anchor that names its own baseline is held to it there: the check does not copy it');
  assert.equal(brokenAnchors[1]!.regionSha256, serveBaseline, 'and the baseline the anchor named is untouched by the check');
  assert.equal(brokenAnchors[2]!.check?.state, 'missing', 'the unheld commit is missing');
  assert.equal(broken.anchorState, 'missing');
  assert.equal(broken.challenged, true, 'the broken entry is challenged for the owner');

  const report = (await runRow(h, fx.runId)).report as Record<string, unknown>;
  const anchors = report.anchors as Record<string, number>;
  assert.deepEqual(anchors, { entries: 2, changed: 0, missing: 1, skipped: 0 }, 'one entry verified, the broken one out as missing');
});

/** The `anchors` operations of a run, in the order they were enqueued: how many anchors each carried, how many bytes, and when it ran. */
async function anchorsOps(h: Harness): Promise<Array<{ anchors: number; bytes: number; createdAt: string; endedAt: string }>> {
  return h.sql.query<{ anchors: number; bytes: number; createdAt: string; endedAt: string }>(
    `SELECT jsonb_array_length("input"->'anchors') AS "anchors",
            octet_length("input"::text) AS "bytes",
            "created_at" AS "createdAt", "ended_at" AS "endedAt"
       FROM "wiki_repo_op" WHERE "owner_id" = $1 AND "kind" = 'anchors' AND "state" = 'succeeded'
      ORDER BY "created_at", "id"`, [h.ownerId],
  ).then((result) => result.rows.map((row) => ({ anchors: Number(row.anchors), bytes: Number(row.bytes), createdAt: row.createdAt, endedAt: row.endedAt })));
}

test('the anchors step puts listEntriesMax entries in one repository operation: 400 entries are two operations, not eight', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  // No dossiers: the run proposes nothing, and the anchors step is what this case is about.
  h.maintenance.dossierPage = (async () => ({ ...(pageOf(fx) as Record<string, unknown>), facts: 0, dossiers: [] })) as unknown as WikiMaintenance['dossierPage'];
  // 400 live entries, one path anchor each: a page of the list's default size (50) sent these out as
  // eight repository operations, each one a wait for the runner's next heartbeat.
  const count = 400;
  await h.prisma.wikiEntry.createMany({
    data: Array.from({ length: count }, (_, i) => ({
      ownerId: h.ownerId, spaceId: fx.spaceId, kind: 'concept', title: `anchored ${i}`, summary: 'a live entry',
      status: 'active', trust: 'auto', currentRevision: 1, fields: { definition: 'x', boundaries: 'y' }, topics: [],
      anchors: [{ type: 'path', path: ANCHOR_REPO.file }],
    })),
  });

  const which = worker(h);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded', { checkAnchor: checkAnchorAgainstRepo });

  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', `the anchors step must not fail: ${job.error ?? ''}`);
  const ops = await anchorsOps(h);
  assert.equal(ops.length, Math.ceil(count / WIKI_ANCHOR_RULES.listEntriesMax), 'the page is the batch: 400 entries fill two operations');
  assert.deepEqual(ops.map((op) => op.anchors), [WIKI_ANCHOR_RULES.listEntriesMax, count - WIKI_ANCHOR_RULES.listEntriesMax], 'each operation carries one anchor an entry, in page order');
  for (const op of ops) {
    // What one operation may carry: a page's entries at `listMaxItems` anchors each, and a payload well
    // inside what a read is packed to (`operationBytes`). A page of path anchors is a few hundred
    // milliseconds of git on the runner, far inside the 300 s the run waits for it.
    assert.ok(op.anchors <= WIKI_ANCHOR_RULES.listEntriesMax * WIKI_LIMITS.listMaxItems, `an operation carries at most a page's anchors: ${op.anchors}`);
    assert.ok(op.bytes < WIKI_REPO_OPS.operationBytes, `an operation's payload stays inside operationBytes: ${op.bytes} bytes`);
  }
  // One at a time: the second operation was enqueued only after the first had settled (the runner's
  // concurrent fetches of one checkout take no lock of their own until 97b8de07f ships).
  assert.ok(Date.parse(ops[1]!.createdAt) >= Date.parse(ops[0]!.endedAt), `no second operation while one is in flight: ${ops.map((op) => `${op.createdAt}->${op.endedAt}`).join(', ')}`);
  // Every one of the 400 entries was checked through those two operations.
  const verified = await h.prisma.wikiEntry.count({ where: { ownerId: h.ownerId, spaceId: fx.spaceId, anchorState: 'verified' } });
  assert.equal(verified, count, 'no entry is left out by the page boundary');
  const report = (await runRow(h, fx.runId)).report as Record<string, unknown>;
  assert.deepEqual(report.anchors, { entries: count, changed: 0, missing: 0, skipped: 0 }, 'the report counts every entry once');
});

test('every entry of a page keeps its own check across the page and the report boundaries, and the page\'s tail is written', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  h.maintenance.dossierPage = (async () => ({ ...(pageOf(fx) as Record<string, unknown>), facts: 0, dossiers: [] })) as unknown as WikiMaintenance['dossierPage'];
  // 201 entries: the page boundary falls between the 200th and the 201st, and a page this size is written
  // back in five reports (four of fifty and a tail of one) — each entry's checks must arrive at its own
  // anchors however the page and its writes are split.
  const count = 201;
  // Ids of this case's own (`fade...`, and no other case's): the anchors list orders by id, so the
  // page boundary and every expected verdict below are read off the entries' own order.
  const idOf = (i: number): string => `fade0000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  const pathOf = (i: number): string => `src/entry-${String(i).padStart(3, '0')}.go`;
  const symbolOf = (i: number): string => `sym${i}`;
  const ownBaselineOf = (i: number): string => createHash('sha256').update(`a baseline entry ${i} named`).digest('hex');
  const gone = new Set([3, 197]);
  await h.prisma.wikiEntry.createMany({
    data: Array.from({ length: count }, (_, i) => ({
      ownerId: h.ownerId, spaceId: fx.spaceId, id: idOf(i), kind: 'concept', title: `anchored ${i}`, summary: 'a live entry',
      status: 'active', trust: 'auto', currentRevision: 1, fields: { definition: 'x', boundaries: 'y' }, topics: [],
      anchors: [
        { type: 'path', path: pathOf(i) },
        ...(i % 4 === 0 ? [{ type: 'symbol', path: pathOf(i), symbol: symbolOf(i), ...(i % 8 === 0 ? { regionSha256: ownBaselineOf(i) } : {}) }] : []),
      ],
    })),
  });
  // The runner this case plays: a path is there unless it is one of the gone ones, and a symbol's region
  // hashes from its own name — so a verdict laid on a page-mate, or a check written to the wrong entry,
  // shows as the wrong region rather than passing.
  const checkAnchorOf = (anchor: Record<string, unknown>): Record<string, unknown> => {
    if (anchor.type === 'path') return { ...anchor, state: gone.has(Number(/entry-(\d+)\.go/u.exec(String(anchor.path))?.[1] ?? -1)) ? 'missing' : 'verified' };
    return { ...anchor, state: 'verified', regionSha256: ANCHOR_REPO.regionOf(String(anchor.symbol ?? '')) };
  };

  // Each changed or missing verdict files a challenge (28 here); this case is about where the verdicts land, so the
  // run triages none of them: investigating 28 against a model that answers `[]` outlasts the passes below.
  const which = worker(h, { triageChallengesMax: 0 });
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded', { checkAnchor: checkAnchorOf });

  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', `the anchors step must not fail: ${job.error ?? ''}`);
  const ops = await anchorsOps(h);
  assert.equal(ops.length, 2, '201 entries are two operations');
  assert.equal(ops[0]!.anchors, count - 1 + 50, 'the first operation carries a full page: the 200 entries\' paths and the 50 symbols of those among them that carry one');
  assert.equal(ops[1]!.anchors, 1 + 1, 'the second operation carries the page\'s tail entry and its symbol');

  const entries = await h.prisma.wikiEntry.findMany({ where: { ownerId: h.ownerId, spaceId: fx.spaceId }, orderBy: { id: 'asc' } });
  assert.equal(entries.length, count);
  let changed = 0;
  let missing = 0;
  for (const [i, entry] of entries.entries()) {
    const anchors = entry.anchors as Array<Record<string, unknown> & { check?: Record<string, unknown> }>;
    assert.equal(anchors.length, i % 4 === 0 ? 2 : 1, `entry ${i} keeps its own anchors`);
    assert.equal(anchors[0]!.check?.state, gone.has(i) ? 'missing' : 'verified', `entry ${i}'s path is its own verdict`);
    if (anchors.length === 2) {
      const own = i % 8 === 0;
      assert.equal(anchors[1]!.check?.state, own ? 'changed' : 'verified', `entry ${i}'s symbol is held to ${own ? 'its own' : 'the found'} region`);
      assert.equal(anchors[1]!.check?.regionSha256, ANCHOR_REPO.regionOf(symbolOf(i)), `entry ${i}'s symbol check carries its own region`);
      if (own) assert.equal(anchors[1]!.check?.baselineSha256, undefined, 'an entry that named its own baseline keeps it');
      else assert.equal(anchors[1]!.check?.baselineSha256, ANCHOR_REPO.regionOf(symbolOf(i)), 'an entry with no baseline adopts the region its own check found');
      if (own) changed += 1;
    }
    if (gone.has(i)) missing += 1;
  }
  assert.equal(changed, Math.ceil(count / 8), 'every entry that named its own baseline reads changed');
  assert.equal(missing, gone.size);
  const report = (await runRow(h, fx.runId)).report as Record<string, unknown>;
  assert.deepEqual(report.anchors, { entries: count, changed, missing, skipped: 0 }, 'the counts are the entries\', whatever report a chunk fell in');
});

// ── A commit an earlier run already checked owes nothing (2026-10-10, `anchorRules.verify.skip`) ─

/**
 * A second maintenance run of the same space, as the trigger would make one beside the first: its own run row and
 * its own queued job, over the same entries and the same checkout. A replay after a `REPO_OP_WAIT` is this second
 * run, run again on the same commit — which is the case these run, and what the canary's replayed runs paid for.
 */
async function runAgain(h: Harness, fx: Fixture): Promise<{ runId: string; jobId: string }> {
  const runId = randomUUID();
  const jobId = randomUUID();
  await h.prisma.wikiMaintenanceRun.create({
    data: { id: runId, spaceId: fx.spaceId, ownerId: h.ownerId, jobId, due: 'backlog', backlog: 0, pendingSessions: 0 },
  });
  await h.prisma.wikiJob.create({ data: { id: jobId, ownerId: h.ownerId, spaceId: fx.spaceId, kind: 'maintain', input: { runId }, state: 'queued' } });
  return { runId, jobId };
}

/** One entry's anchors as its row holds them, checks and all: what "nothing was written again" is read from. */
async function entryAnchors(h: Harness, entryId: string): Promise<unknown> {
  return (await h.prisma.wikiEntry.findFirstOrThrow({ where: { id: entryId }, select: { anchors: true } })).anchors;
}

/** What one run of a page's entries reports under `anchors`. */
async function anchorsReport(h: Harness, runId: string): Promise<Record<string, number>> {
  return ((await runRow(h, runId)).report as { anchors: Record<string, number> }).anchors;
}

/** The anchors one operation carried, as the runner was handed them. */
async function anchorsSent(h: Harness, jobId: string): Promise<number> {
  return h.sql.query<{ anchors: number }>(
    `SELECT jsonb_array_length("input"->'anchors') AS "anchors" FROM "wiki_repo_op"
      WHERE "job_id" = $1 AND "kind" = 'anchors'`, [jobId],
  ).then((result) => result.rows.reduce((total, row) => total + Number(row.anchors), 0));
}

/** Three entries' ids of one case's own (`feed…`, and no other case's): entries outlive a case, and the anchors
 * list orders by id — so two cases seeding the same anchors need two sets of ids. */
function groupOf(group: string): string[] {
  return [1, 2, 3].map((n) => `${group}-0000-4000-8000-${String(n).padStart(12, '0')}`);
}

/** Three entries whose anchors are the shape a first check leaves them in: a path and a commit, a symbol that
 * named no baseline (its check adopts the region it found), and another path. Nothing names a baseline of its own,
 * which is the one shape a later run on the same commit may leave alone. */
async function onceEntries(h: Harness, spaceId: string, ids: string[]): Promise<void> {
  await h.prisma.wikiEntry.createMany({
    data: [
      [{ type: 'path', path: ANCHOR_REPO.file }, { type: 'commit', sha: ANCHOR_REPO.commit }],
      [{ type: 'symbol', path: ANCHOR_REPO.file, symbol: 'main' }],
      [{ type: 'path', path: ANCHOR_REPO.file }],
    ].map((anchors, i) => ({
      id: ids[i]!, ownerId: h.ownerId, spaceId, kind: 'concept', title: `once ${i}`, summary: 'a live entry',
      status: 'active', trust: 'auto', currentRevision: 1, fields: { definition: 'x', boundaries: 'y' }, topics: [], anchors,
    })),
  });
}

test('a second run on the commit an earlier run checked re-checks nothing: no anchors operation, no write at all', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  // No dossiers: the anchors step is what this case is about.
  h.maintenance.dossierPage = (async () => ({ ...(pageOf(fx) as Record<string, unknown>), facts: 0, dossiers: [] })) as unknown as WikiMaintenance['dossierPage'];
  const once = groupOf('feed0001');
  await onceEntries(h, fx.spaceId, once);

  const which = worker(h);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded', { checkAnchor: checkAnchorAgainstRepo });
  assert.equal((await jobOf(h, fx.jobId)).state, 'succeeded', (await jobOf(h, fx.jobId)).error ?? '');
  assert.deepEqual((await repoOpsOf(h, fx.jobId)).map((op) => op.kind), ['snapshot', 'anchors'], 'the first run checks them once');
  assert.equal(await anchorsSent(h, fx.jobId), 4, 'every anchor of the three entries went out');
  assert.equal((await anchorsReport(h, fx.runId)).entries, 3, 'nothing was checked at this commit before this run');
  const written = await Promise.all(once.map((id) => entryAnchors(h, id)));

  // The same space, the same snapshot commit: the second run a replay makes, and the round after a round whose
  // origin/main has not moved.
  const again = await runAgain(h, fx);
  const second = worker(h);
  await pass(h, second, async () => (await jobOf(h, again.jobId)).state === 'succeeded', { checkAnchor: checkAnchorAgainstRepo });

  const job = await jobOf(h, again.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.deepEqual((await repoOpsOf(h, again.jobId)).map((op) => op.kind), ['snapshot'],
    'every entry was already checked at this commit: the runner is handed no anchors at all');
  assert.deepEqual(await Promise.all(once.map((id) => entryAnchors(h, id))), written, 'and not one check was written again');
  assert.deepEqual(await anchorsReport(h, again.runId), { entries: 0, changed: 0, missing: 0, skipped: 3 },
    'entries counts what the run wrote; what it left alone is skipped and nothing else');
});

test('a snapshot that moved, and does not reach the commit the checks were made on, re-checks every entry, and the checks carry the commit they were made on', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  h.maintenance.dossierPage = (async () => ({ ...(pageOf(fx) as Record<string, unknown>), facts: 0, dossiers: [] })) as unknown as WikiMaintenance['dossierPage'];
  const once = groupOf('feed0011');
  await onceEntries(h, fx.spaceId, once);

  const which = worker(h);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded', { checkAnchor: checkAnchorAgainstRepo });
  const before = await Promise.all(once.map((id) => entryAnchors(h, id)));

  // origin/main moved: the space's snapshot is the new commit, and the runner answers from it.
  const moved = 'f'.repeat(40);
  await h.sql.query('UPDATE "wiki_repo_snapshot" SET "sha" = $2 WHERE "space_id" = $1', [fx.spaceId, moved]);
  const again = await runAgain(h, fx);
  const second = worker(h);
  await pass(h, second, async () => (await jobOf(h, again.jobId)).state === 'succeeded', { checkAnchor: checkAnchorAgainstRepo, snapshotSha: moved });

  const job = await jobOf(h, again.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.deepEqual((await repoOpsOf(h, again.jobId)).map((op) => op.kind), ['snapshot', 'anchors'],
    'a check made on a commit the snapshot does not reach has no diff to vouch for it: the whole page goes out again');
  assert.equal(await anchorsSent(h, again.jobId), 4, 'every anchor of it');
  assert.deepEqual(await anchorsReport(h, again.runId), { entries: 3, changed: 0, missing: 0, skipped: 0 }, 'nothing was already checked at the moved commit');
  const after = await Promise.all(once.map((id) => entryAnchors(h, id)));
  for (const [i, anchors] of after.entries()) {
    for (const anchor of anchors as Array<{ check?: { ref?: string | null } }>) {
      assert.equal(anchor.check?.ref, moved, `entry ${i}'s check was made on the commit that just moved`);
    }
  }
  assert.notDeepEqual(after, before, 'so what is written moved with it');
});

test('a page is checked entry by entry: only the entries that still owe a check at this commit go out', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  h.maintenance.dossierPage = (async () => ({ ...(pageOf(fx) as Record<string, unknown>), facts: 0, dossiers: [] })) as unknown as WikiMaintenance['dossierPage'];
  // Four entries, in id order: checked at this commit (skipped); never checked (sent); a symbol that names its
  // own baseline, checked at this commit and verified there — the shape a Re-confirm leaves, which no rule can
  // prove still holds, so it goes out too; and a symbol whose check adopted the region it found (skipped).
  const ids = ['feed0002-0000-4000-8000-000000000001', 'feed0002-0000-4000-8000-000000000002', 'feed0002-0000-4000-8000-000000000003', 'feed0002-0000-4000-8000-000000000004'];
  const at = '2026-10-01T00:00:00.000Z';
  const serveRegion = ANCHOR_REPO.regionOf('serve');
  await h.prisma.wikiEntry.createMany({
    data: [
      [{ type: 'path', path: ANCHOR_REPO.file, check: { state: 'verified', ref: REPO.sha, at } }],
      [{ type: 'path', path: ANCHOR_REPO.file }],
      [{ type: 'symbol', path: ANCHOR_REPO.file, symbol: 'serve', regionSha256: serveRegion, check: { state: 'verified', ref: REPO.sha, at, regionSha256: serveRegion } }],
      [{ type: 'symbol', path: ANCHOR_REPO.file, symbol: 'main', check: { state: 'verified', ref: REPO.sha, at, regionSha256: ANCHOR_REPO.regionOf('main'), baselineSha256: ANCHOR_REPO.regionOf('main') } }],
    ].map((anchors, i) => ({
      id: ids[i]!, ownerId: h.ownerId, spaceId: fx.spaceId, kind: 'concept', title: `mixed ${i}`, summary: 'a live entry',
      status: 'active', trust: 'auto', currentRevision: 1, fields: { definition: 'x', boundaries: 'y' }, topics: [], anchors,
    })),
  });
  const before = await Promise.all(ids.map((id) => entryAnchors(h, id)));

  const which = worker(h);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded', { checkAnchor: checkAnchorAgainstRepo });

  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.equal(await anchorsSent(h, fx.jobId), 2, 'the unchecked path and the symbol that names its own baseline go out; the two already checked here do not');
  assert.deepEqual(await anchorsReport(h, fx.runId), { entries: 2, changed: 0, missing: 0, skipped: 2 },
    'two entries written, two left alone');
  const after = await Promise.all(ids.map((id) => entryAnchors(h, id)));
  assert.deepEqual(after[0], before[0], 'the entry checked at this commit is not written again');
  assert.deepEqual(after[3], before[3], 'and neither is the one whose check adopted its own region');
  assert.notDeepEqual(after[1], before[1], 'the entry that had no check got one');
  assert.notDeepEqual(after[2], before[2], 'and the one that names its own baseline was checked again, though its check stood on this commit');
});

test('a baseline the owner\'s Re-confirm moved is re-checked, though its check stands on this very commit', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  h.maintenance.dossierPage = (async () => ({ ...(pageOf(fx) as Record<string, unknown>), facts: 0, dossiers: [] })) as unknown as WikiMaintenance['dossierPage'];
  // The symbol was found changed at this commit, and the owner re-confirmed: `rebaselinedAnchors` is the
  // transform the service applies for it (wiki.service.ts, the reconfirm answer), and it leaves exactly what a
  // plain check leaves — the anchor naming the region that check found, checked and verified, ref unchanged.
  const serveRegion = ANCHOR_REPO.regionOf('serve');
  const reconfirmed = rebaselinedAnchors([{
    type: 'symbol', path: ANCHOR_REPO.file, symbol: 'serve', regionSha256: 'c'.repeat(64),
    check: { state: 'changed', ref: REPO.sha, at: '2026-10-01T00:00:00.000Z', regionSha256: serveRegion },
  }]);
  assert.equal(reconfirmed.changed, true, 'the re-confirm moved the baseline');
  assert.equal((reconfirmed.anchors[0] as { regionSha256?: string }).regionSha256, serveRegion, 'to the region the check found');
  assert.equal(reconfirmed.anchors[0]!.check?.ref, REPO.sha, 'and its check still stands on this very commit');
  const [id] = ['feed0003-0000-4000-8000-000000000001'];
  await h.prisma.wikiEntry.create({
    data: {
      id, ownerId: h.ownerId, spaceId: fx.spaceId, kind: 'concept', title: 'reconfirmed', summary: 'a live entry',
      status: 'active', trust: 'auto', currentRevision: 1, fields: { definition: 'x', boundaries: 'y' }, topics: [],
      anchors: reconfirmed.anchors as unknown as Prisma.InputJsonValue,
    },
  });

  const which = worker(h);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded', { checkAnchor: checkAnchorAgainstRepo });

  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.equal(await anchorsSent(h, fx.jobId), 1, 'the anchor a re-confirm re-baselined is checked again');
  assert.deepEqual(await anchorsReport(h, fx.runId), { entries: 1, changed: 0, missing: 0, skipped: 0 }, 'and counted as written, not as skipped');
  const anchors = (await entryAnchors(h, id)) as Array<{ check?: { state?: string; ref?: string | null; at?: string | null; regionSha256?: string } }>;
  assert.equal(anchors[0]!.check?.state, 'verified');
  assert.equal(anchors[0]!.check?.ref, REPO.sha);
  assert.notEqual(anchors[0]!.check?.at, '2026-10-01T00:00:00.000Z', 'the check is this run\'s, not the one the re-confirm kept');
});

// ── A check nothing has moved since owes nothing either (2026-10-10, `anchorRules.verify.skip`) ──────────────────

/**
 * The commit the cases below last checked their entries at: one the snapshot (REPO.sha) reaches — each case's
 * fixture lists it among the snapshot's commits — so the run can ask the runner for a diff from it.
 */
const CHECKED = createHash('sha1').update('the commit the entries were last checked at').digest('hex');
const CHECKED_AT = '2026-10-09T00:00:00.000Z';

/** A last check as an earlier run left it, on CHECKED unless `ref` says otherwise. */
function checkedOn(state: 'verified' | 'missing' | 'changed', extra: Record<string, unknown> = {}, ref: string = CHECKED): Record<string, unknown> {
  return { state, ref, at: CHECKED_AT, ...extra };
}

/** Entries with the anchors given, under ids of one case's own (`prefix`, numbered from 1): the list orders by id, so do these. */
async function anchoredEntries(h: Harness, spaceId: string, prefix: string, anchors: Array<Array<Record<string, unknown>>>): Promise<string[]> {
  const ids = anchors.map((_, i) => `${prefix}-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
  await h.prisma.wikiEntry.createMany({
    data: anchors.map((list, i) => ({
      id: ids[i]!, ownerId: h.ownerId, spaceId, kind: 'concept', title: `anchored ${prefix} ${i}`, summary: 'a live entry',
      status: 'active', trust: 'auto', currentRevision: 1, fields: { definition: 'x', boundaries: 'y' }, topics: [],
      anchors: list as unknown as Prisma.InputJsonValue,
    })),
  });
  return ids;
}

/** What the run's `anchors` operations handed the runner, anchor by anchor and in order: its type and what it names. */
async function anchorsAsked(h: Harness, jobId: string): Promise<string[]> {
  const rows = await h.sql.query<{ input: { anchors?: Array<Record<string, unknown>> } }>(
    `SELECT "input" FROM "wiki_repo_op" WHERE "job_id" = $1 AND "kind" = 'anchors' ORDER BY "created_at", "id"`, [jobId],
  );
  return rows.rows.flatMap((row) => (row.input.anchors ?? []).map((anchor) =>
    `${String(anchor.type)} ${String(anchor.path ?? anchor.sha ?? '')}${anchor.symbol === undefined ? '' : `#${String(anchor.symbol)}`}`));
}

/** The diffs the run asked for, in order: from which commit to which, and when each was asked and settled. */
async function diffsAsked(h: Harness, jobId: string): Promise<Array<{ from: string; to: string; createdAt: string; endedAt: string }>> {
  return h.sql.query<{ from: string; to: string; createdAt: string; endedAt: string }>(
    `SELECT "input"->>'from' AS "from", "input"->>'to' AS "to", "created_at" AS "createdAt", "ended_at" AS "endedAt"
       FROM "wiki_repo_op" WHERE "job_id" = $1 AND "kind" = 'diff' ORDER BY "created_at", "id"`, [jobId],
  ).then((result) => result.rows);
}

/** The runner at REPO.sha: a path is there unless `gone` names it, a commit an ancestor when `reached` holds it, and a symbol's region hashes from its name. */
function runnerAt(gone: readonly string[], reached: readonly string[] = []): (anchor: Record<string, unknown>) => Record<string, unknown> {
  return (anchor) => {
    if (anchor.type === 'path') return { ...anchor, state: gone.includes(String(anchor.path)) ? 'missing' : 'verified' };
    if (anchor.type === 'commit') return { ...anchor, state: reached.includes(String(anchor.sha)) ? 'verified' : 'missing' };
    return { ...anchor, state: 'verified', regionSha256: ANCHOR_REPO.regionOf(String(anchor.symbol ?? '')) };
  };
}

/** No dossiers: the run proposes nothing, and the anchors step is what these cases are about. */
function noDossiers(h: Harness, fx: Fixture): void {
  h.maintenance.dossierPage = (async () => ({ ...(pageOf(fx) as Record<string, unknown>), facts: 0, dossiers: [] })) as unknown as WikiMaintenance['dossierPage'];
}

test('a path checked since is checked again when the diff moves it — an A, a D, a T, either side of an R, a C\'s new side — and not when it only modifies it', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { snapshot: { files: {}, commits: [CHECKED] } });
  noDossiers(h, fx);
  // One path an entry, found there on CHECKED but the one found missing there; what the diff since does to each:
  const paths: Array<[string, boolean]> = [
    ['src/kept.go', false], //            nothing (a sibling's A, src/kept.go.orig, names another file)
    ['src/edited.go', false], //          M: it is still there
    ['src/added.go', true], //            A
    ['src/deleted.go', true], //          D
    ['src/moved-away.go', true], //       R, its old side
    ['src/moved-here.go', true], //       R, its new side
    ['src/copied-here.go', true], //      C, its new side
    ['src/copied-from.go', false], //     C, its old side: a copy leaves its source where it was
    ['src/retyped', true], //             T
    ['src/tree-edited', false], //        a directory, a file under which is M
    ['src/tree-grown', true], //          a directory, a file under which is A
    ['src/tree-shrunk', true], //         a directory, a file under which is D
    ['src/tree', false], //               a directory that is a prefix of the ones above but holds nothing they name
    ['./src//deleted-too.go/', true], //  D of src/deleted-too.go: the path as the runner spells it
    ['src/back.go', true], //             found missing on CHECKED, A since: it came back
  ];
  const ids = await anchoredEntries(h, fx.spaceId, 'beef0001', paths.map(([path]) => [
    { type: 'path', path, check: checkedOn(path === 'src/back.go' ? 'missing' : 'verified') },
  ]));
  const diff = [
    { status: 'A', path: 'src/kept.go.orig' },
    { status: 'M', path: 'src/edited.go' },
    { status: 'A', path: 'src/added.go' },
    { status: 'D', path: 'src/deleted.go' },
    { status: 'R100', path: 'lib/moved-away.go', from: 'src/moved-away.go' },
    { status: 'R087', path: 'src/moved-here.go', from: 'lib/moved-here.go' },
    { status: 'C075', path: 'src/copied-here.go', from: 'src/copied-from.go' },
    { status: 'T', path: 'src/retyped' },
    { status: 'M', path: 'src/tree-edited/a.go' },
    { status: 'A', path: 'src/tree-grown/new.go' },
    { status: 'D', path: 'src/tree-shrunk/old.go' },
    { status: 'D', path: 'src/deleted-too.go' },
    { status: 'A', path: 'src/back.go' },
  ];
  const before = await Promise.all(ids.map((id) => entryAnchors(h, id)));

  const which = worker(h, { wake: true });
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded', {
    checkAnchor: runnerAt(['src/deleted.go', 'src/moved-away.go', './src//deleted-too.go/']),
    diffs: { [CHECKED]: { files: diff, docs: [] } },
  });

  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.deepEqual((await repoOpsOf(h, fx.jobId)).map((op) => op.kind), ['snapshot', 'diff', 'anchors'], 'one diff, then one operation for what it did not vouch for');
  assert.deepEqual((await diffsAsked(h, fx.jobId)).map((op) => [op.from, op.to]), [[CHECKED, REPO.sha]], 'from the commit the checks were made on to the snapshot\'s');
  const due = paths.filter(([, again]) => again).map(([path]) => `path ${path}`);
  assert.deepEqual(await anchorsAsked(h, fx.jobId), due, 'exactly the paths the diff may have moved go out');
  const after = await Promise.all(ids.map((id) => entryAnchors(h, id)));
  for (const [i, [path, again]] of paths.entries()) {
    const check = (after[i] as Array<{ check?: { ref?: string } }>)[0]!.check;
    if (again) assert.equal(check?.ref, REPO.sha, `${path} is checked at the snapshot's commit`);
    else assert.deepEqual(after[i], before[i], `${path}: nothing of it is written`);
  }
  const back = await h.prisma.wikiEntry.findFirstOrThrow({ where: { id: ids[14]! } });
  assert.equal(back.anchorState, 'verified', 'the path that came back reads verified again');
  assert.deepEqual(await anchorsReport(h, fx.runId), { entries: due.length, changed: 0, missing: 3, skipped: paths.length - due.length },
    'what was checked is counted as written, the rest as skipped');
});

test('a symbol checked since is checked again on any change to its file, a modification too; one that names its own baseline, or was re-confirmed, always', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { snapshot: { files: {}, commits: [CHECKED] } });
  noDossiers(h, fx);
  const region = (symbol: string): string => ANCHOR_REPO.regionOf(symbol);
  // The re-confirm of a symbol found changed on CHECKED: it names the region that check found as its own baseline.
  const reconfirmed = rebaselinedAnchors([{
    type: 'symbol', path: 'src/app.go', symbol: 'again', regionSha256: 'c'.repeat(64),
    check: { state: 'changed', ref: CHECKED, at: CHECKED_AT, regionSha256: region('again') },
  }]).anchors;
  const ids = await anchoredEntries(h, fx.spaceId, 'beef0002', [
    // 0: its check adopted its region, and nothing in the diff is its file: left alone.
    [{ type: 'symbol', path: 'src/app.go', symbol: 'main', check: checkedOn('verified', { regionSha256: region('main'), baselineSha256: region('main') }) }],
    // 1: adopted, and its file is modified: its region may have moved.
    [{ type: 'symbol', path: 'src/server.go', symbol: 'serve', check: checkedOn('verified', { regionSha256: region('serve'), baselineSha256: region('serve') }) }],
    // 2: adopted, in a directory a file under which is modified.
    [{ type: 'symbol', path: 'src/tree', symbol: 'walk', check: checkedOn('verified', { regionSha256: region('walk'), baselineSha256: region('walk') }) }],
    // 3: it names its own baseline, a proposer's, and its file did not change: no rule proves it.
    [{ type: 'symbol', path: 'src/app.go', symbol: 'own', regionSha256: region('own'), check: checkedOn('verified', { regionSha256: region('own') }) }],
    // 4: re-confirmed, and its file did not change.
    reconfirmed as unknown as Array<Record<string, unknown>>,
    // 5: a path whose file is modified: a modification does not move a path.
    [{ type: 'path', path: 'src/server.go', check: checkedOn('verified') }],
  ]);
  const before = await Promise.all(ids.map((id) => entryAnchors(h, id)));

  const which = worker(h, { wake: true });
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded', {
    checkAnchor: runnerAt([]),
    diffs: { [CHECKED]: { files: [{ status: 'M', path: 'src/server.go' }, { status: 'M', path: 'src/tree/leaf.go' }], docs: [] } },
  });

  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.deepEqual(await anchorsAsked(h, fx.jobId),
    ['symbol src/server.go#serve', 'symbol src/tree#walk', 'symbol src/app.go#own', 'symbol src/app.go#again'],
    'the modified file\'s symbol, the one under the modified directory, and the two baselines no check can vouch for');
  const after = await Promise.all(ids.map((id) => entryAnchors(h, id)));
  assert.deepEqual(after[0], before[0], 'the symbol whose file did not change is not written');
  assert.deepEqual(after[5], before[5], 'nor is the path whose file was only modified');
  for (const i of [1, 2, 3, 4]) {
    assert.equal((after[i] as Array<{ check?: { ref?: string; state?: string } }>)[0]!.check?.ref, REPO.sha, `symbol ${i} is checked at the snapshot's commit`);
  }
  assert.deepEqual(await anchorsReport(h, fx.runId), { entries: 4, changed: 0, missing: 0, skipped: 2 });
});

test('a commit found verified is left alone while the snapshot reaches it; one found missing, or one the snapshot no longer reaches, is checked again', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const sha = (what: string): string => createHash('sha1').update(what).digest('hex');
  const reached = sha('a commit main has had all along');
  const merged = sha('a commit main has merged since it was found missing');
  const absent = sha('a commit main never had');
  const dropped = sha('a commit a rewrite of main dropped');
  const fx = await fixture(h, { snapshot: { files: {}, commits: [CHECKED, reached, merged] } });
  noDossiers(h, fx);
  const ids = await anchoredEntries(h, fx.spaceId, 'beef0003', [
    [{ type: 'commit', sha: reached, check: checkedOn('verified') }], //  0: left alone
    [{ type: 'commit', sha: merged, check: checkedOn('missing') }], //    1: checked again, and found now
    [{ type: 'commit', sha: absent, check: checkedOn('missing') }], //    2: checked again, still missing
    [{ type: 'commit', sha: dropped, check: checkedOn('verified') }], //  3: checked again: the snapshot no longer reaches it
    // 4: every anchor holds — a path nothing moved and a commit reached: left alone.
    [{ type: 'path', path: 'src/kept.go', check: checkedOn('verified') }, { type: 'commit', sha: reached, check: checkedOn('verified') }],
    // 5: one anchor that does not hold re-checks the entry whole, its reached commit too.
    [{ type: 'commit', sha: reached, check: checkedOn('verified') }, { type: 'path', path: 'src/deleted.go', check: checkedOn('verified') }],
  ]);
  const before = await Promise.all(ids.map((id) => entryAnchors(h, id)));

  const which = worker(h, { wake: true });
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded', {
    checkAnchor: runnerAt(['src/deleted.go'], [reached, merged]),
    diffs: { [CHECKED]: { files: [{ status: 'D', path: 'src/deleted.go' }], docs: [] } },
  });

  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.deepEqual(await anchorsAsked(h, fx.jobId), [`commit ${merged}`, `commit ${absent}`, `commit ${dropped}`, `commit ${reached}`, 'path src/deleted.go']);
  const after = await Promise.all(ids.map((id) => entryAnchors(h, id)));
  assert.deepEqual(after[0], before[0], 'the reached commit is not written');
  assert.deepEqual(after[4], before[4], 'nor the entry whose every anchor holds');
  const states = await Promise.all(ids.map((id) => h.prisma.wikiEntry.findFirstOrThrow({ where: { id }, select: { anchorState: true } })));
  assert.deepEqual(states.map((row) => row.anchorState), ['unchecked', 'verified', 'missing', 'missing', 'unchecked', 'missing'],
    'the merged commit reads verified now, the absent one and the dropped one missing, and the entry whose path went with it missing');
  assert.deepEqual(await anchorsReport(h, fx.runId), { entries: 4, changed: 0, missing: 3, skipped: 2 });
});

test('the diffs go to the commits most anchors were checked at, anchorDiffsMax of them, one at a time; the entries checked at any other are checked again', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const cap = WIKI_MAINTAIN_JOB.anchorDiffsMax;
  // cap + 2 commits the snapshot reaches, the first with the most entries checked at it and the last with one, and
  // a commit it does not reach with more entries than any: none of their files moved.
  const refs = Array.from({ length: cap + 2 }, (_, i) => createHash('sha1').update(`a commit the space's checks were made on, ${i}`).digest('hex'));
  const far = createHash('sha1').update('a commit the snapshot does not reach').digest('hex');
  const fx = await fixture(h, { snapshot: { files: {}, commits: [...refs].reverse() } });
  noDossiers(h, fx);
  const groups = [...refs.map((ref, i) => ({ ref, count: cap + 2 - i })), { ref: far, count: cap + 3 }];
  const anchors = groups.flatMap((group, g) => Array.from({ length: group.count }, (_, n) => [
    { type: 'path', path: `src/group-${g}/file-${n}.go`, check: checkedOn('verified', {}, group.ref) },
  ]));
  await anchoredEntries(h, fx.spaceId, 'beef0004', anchors);

  const which = worker(h, { wake: true });
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded', { checkAnchor: runnerAt([]) });

  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  const diffs = await diffsAsked(h, fx.jobId);
  assert.deepEqual(diffs.map((op) => op.from), refs.slice(0, cap), `the ${cap} commits most anchors were checked at, the most first`);
  for (const [i, op] of diffs.entries()) {
    assert.equal(op.to, REPO.sha);
    if (i > 0) assert.ok(Date.parse(op.createdAt) >= Date.parse(diffs[i - 1]!.endedAt), 'no diff is asked while another is in flight');
  }
  const again = groups.flatMap((group, g) => (g < cap ? [] : Array.from({ length: group.count }, (_, n) => `path src/group-${g}/file-${n}.go`)));
  assert.deepEqual(await anchorsAsked(h, fx.jobId), again, 'what the cap left without a diff, and what the snapshot does not reach, is checked again');
  const left = groups.slice(0, cap).reduce((total, group) => total + group.count, 0);
  assert.deepEqual(await anchorsReport(h, fx.runId), { entries: again.length, changed: 0, missing: 0, skipped: left });
});

test('the entries that still owe a check go out together whichever page they were read on: 450 entries, 12 of them due, are one operation', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { snapshot: { files: {}, commits: [CHECKED] } });
  noDossiers(h, fx);
  const count = 450;
  const pathOf = (i: number): string => `src/e-${String(i).padStart(3, '0')}.go`;
  // Due: every 50th entry from the 7th, whose file the diff deletes; one never checked; one whose check names no commit;
  // one found missing on CHECKED, which is checked again though nothing moved it. Left alone: the rest, checked on
  // CHECKED and not moved since, and one checked on this very commit.
  const deleted = new Set(Array.from({ length: count }, (_, i) => i).filter((i) => i % 50 === 7));
  const due = new Set([...deleted, 100, 200, 300]);
  await anchoredEntries(h, fx.spaceId, 'beef0005', Array.from({ length: count }, (_, i) => [{
    type: 'path',
    path: pathOf(i),
    ...(i === 100 ? {} : { check: i === 200 ? checkedOn('verified', {}, 'main') : i === 300 ? checkedOn('missing') : i === 400 ? checkedOn('verified', {}, REPO.sha) : checkedOn('verified') }),
  }]));

  const which = worker(h, { wake: true });
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded', {
    checkAnchor: runnerAt([...deleted].map(pathOf)),
    diffs: { [CHECKED]: { files: [...deleted].map((i) => ({ status: 'D', path: pathOf(i) })), docs: [] } },
  });

  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  const ops = await anchorsOps(h);
  assert.deepEqual(ops.map((op) => op.anchors), [due.size], 'the due entries of three pages are one operation');
  assert.deepEqual(await anchorsAsked(h, fx.jobId), [...due].sort((a, b) => a - b).map((i) => `path ${pathOf(i)}`), 'in the list\'s order');
  assert.deepEqual(await anchorsReport(h, fx.runId), { entries: due.size, changed: 0, missing: deleted.size, skipped: count - due.size });
});

test('a diff the runner could not make vouches for nothing: the entries checked at its commit are checked again, and the run goes on', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { snapshot: { files: {}, commits: [CHECKED] } });
  noDossiers(h, fx);
  await anchoredEntries(h, fx.spaceId, 'beef0006', [
    [{ type: 'path', path: 'src/kept.go', check: checkedOn('verified') }],
    [{ type: 'path', path: 'src/also-kept.go', check: checkedOn('verified') }],
  ]);

  const which = worker(h, { wake: true });
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded', { checkAnchor: runnerAt([]), failDiffs: true });

  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.deepEqual((await repoOpsOf(h, fx.jobId)).map((op) => op.kind), ['snapshot', 'diff', 'anchors']);
  assert.deepEqual(await anchorsAsked(h, fx.jobId), ['path src/kept.go', 'path src/also-kept.go']);
  assert.deepEqual(await anchorsReport(h, fx.runId), { entries: 2, changed: 0, missing: 0, skipped: 0 });
});

test('anchor verdicts that name anchors no entry asked for fail the run: nothing is laid on a guess', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  h.maintenance.dossierPage = (async () => ({ ...(pageOf(fx) as Record<string, unknown>), facts: 0, dossiers: [] })) as unknown as WikiMaintenance['dossierPage'];
  const first = '00000000-0000-4000-8000-000000000010';
  await h.prisma.wikiEntry.create({
    data: {
      id: first, ownerId: h.ownerId, spaceId: fx.spaceId, kind: 'concept', title: 'the kept entry, again', summary: 'a live entry',
      status: 'active', trust: 'auto', currentRevision: 1, fields: { definition: 'x', boundaries: 'y' }, topics: [],
      anchors: [{ type: 'path', path: ANCHOR_REPO.file }],
    },
  });
  // A runner that answers one check with an echo naming a different type than the anchor at that
  // index: the run cannot tell whose verdict it is, so it fails as content and writes nothing.
  const lying = (anchor: Record<string, unknown>): Record<string, unknown> => ({
    ...checkAnchorAgainstRepo(anchor),
    ...(anchor.type === 'path' ? { type: 'commit' } : {}),
  });

  const which = worker(h);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'failed', { checkAnchor: lying });

  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'failed');
  assert.equal(job.failure_kind, 'content');
  assert.match(job.error ?? '', /refuses to guess/u);
  const kept = await h.prisma.wikiEntry.findFirstOrThrow({ where: { id: first } });
  assert.equal(((kept.anchors as unknown[])[0] as { check?: unknown }).check, undefined, 'no verdict is laid on a guess');
});

test('a run made while the space is catching up writes no document and proposes no plan change, and owes no articles job', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { catchUp: 'active' });
  h.model.answer = extractor(fx, 1);
  h.maintenance.dossierPage = (async () => pageOf(fx)) as unknown as WikiMaintenance['dossierPage'];

  const which = worker(h);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded');

  const run = await runRow(h, fx.runId);
  assert.equal(run.outcome, 'succeeded');
  const report = run.report as Record<string, unknown>;
  const docs = report.docs as Record<string, unknown>;
  assert.equal(docs.skipped, 'catching_up');
  assert.equal(docs.planVersion, null);
  assert.equal(docs.proposal, null);
  // Nothing of the documents was read: the only repository operation is the snapshot and the anchors.
  const kinds = await h.sql.query<{ kind: string }>(
    `SELECT "kind" FROM "wiki_repo_op" WHERE "owner_id" = $1`, [h.ownerId],
  ).then((result) => result.rows.map((row) => row.kind));
  assert.ok(!kinds.includes('diff'), 'the repository\'s half of the documents is not read');
  assert.equal((await jobRows(h)).filter((job) => job.kind === 'articles').length, 0);
});

// ── The pass that only checks the agent's notes (`maintenance.job.server.claims`) ──────────────────────

/** A session id on the side of the hold-out asked for (`wikiClaimsHeldOut`). */
function sessionOn(heldOut: boolean): string {
  for (;;) {
    const id = randomUUID();
    if (wikiClaimsHeldOut(id) === heldOut) return id;
  }
}

/** The tool call the runner would record: its two events. Answers the tool_use event, what a note's op names. */
async function recordCall(h: Harness, sessionId: string, name: string, input: Record<string, unknown>, output: string, isError = false): Promise<string> {
  const toolUseId = `toolu_${randomUUID().replace(/-/gu, '')}`;
  const use = randomUUID();
  const insert = `INSERT INTO "run_event"("id","session_id","seq","type","payload")
    VALUES ($1,$2,(SELECT COALESCE(MAX("seq"), 0) + 1 FROM "run_event" WHERE "session_id" = $2),$3,$4)`;
  await h.sql.query(insert, [use, sessionId, 'tool_use', JSON.stringify({ id: toolUseId, name, input })]);
  await h.sql.query(insert, [randomUUID(), sessionId, 'tool_result', JSON.stringify({ toolUseId, isError, content: output })]);
  return use;
}

/** A session of the space that ran the failing test, and wrote each of `notes` to a memory file. Answers its id and the events. */
async function workedSession(h: Harness, fx: Fixture, over: { heldOut?: boolean; notes?: string[]; engine?: string } = {}): Promise<{ id: string; writes: Map<string, string> }> {
  const id = sessionOn(over.heldOut === true);
  await h.prisma.session.create({
    data: {
      id, title: `修 fixture 的端口 ${id.slice(0, 8)}`, prompt: 'p', ownerId: h.ownerId, creatorId: h.ownerId, dispatchOrigin: 'USER', turnState: null, finishedAt: new Date(), 
      lastTurnAt: new Date(Date.now() - 3_600_000), workspaceId: fx.workspaceId, ...(over.engine ? { engine: over.engine } : {}),
    },
  });
  // A failure the same command then gets past: what a dossier's packer keeps, with the owner's words.
  await h.sql.query(
    `INSERT INTO "conversation_turn"("id","session_id","seq","client_turn_id","content","status","kind","send_intent")
     VALUES ($1,$2,1,$3,$4,'ANSWERED','message','NEXT_TURN')`,
    [randomUUID(), id, `spec-${randomUUID()}`, '以后 fixture 里不要写死端口，一律从 fixture 的返回值里取。'],
  );
  await recordCall(h, id, 'Bash', { command: 'go test ./...' }, 'connect ECONNREFUSED 127.0.0.1:9000', true);
  await recordCall(h, id, 'Bash', { command: 'go test ./...' }, 'ok  	example.com/app	0.214s');
  const writes = new Map<string, string>();
  for (const [at, note] of (over.notes ?? []).entries()) {
    const file = `note-${at + 1}.md`;
    writes.set(file, await recordCall(h, id, 'Write', { file_path: `/home/me/.claude/projects/app/memory/${file}`, content: `---\ntype: project\n---\n${note}\n` }, 'File created.'));
  }
  return { id, writes };
}

/** A fixture read by the server's own reader, not a page the spec wrote: its sessions are whatever is on its repository. */
async function realFixture(h: Harness, over: { activeEntries?: number } = {}): Promise<Fixture> {
  h.maintenance.dossierPage = WikiMaintenance.prototype.dossierPage;
  const fx = await fixture(h, { expect: false, ...over });
  const space = await h.prisma.wikiSpace.findUniqueOrThrow({ where: { id: fx.spaceId }, select: { repoUrlNorm: true } });
  await h.prisma.workspace.update({ where: { id: fx.workspaceId }, data: { repoUrl: `https://${space.repoUrlNorm}.git` } });
  return fx;
}

const isExtraction = (prompt: string): boolean => prompt.includes('Output the JSON array now.');
const isNotesPass = (prompt: string): boolean => prompt.includes('Output the JSON object now.');

/** The line of the case file the fixture's entry cites. */
function toolLineOf(prompt: string): string {
  return /\n(L\d+) tool: \$ go test[^\n]*ERR:/u.exec(prompt)![1]!;
}

/** The same pitfall under `title`, citing the failing test's line of the case in `prompt`. */
function entryOf(fx: Fixture, prompt: string, title: string, note?: string): Record<string, unknown> {
  return { ...pitfall(fx, title), sources: [{ ref: toolLineOf(prompt), quote: 'connect ECONNREFUSED 127.0.0.1:9000' }], ...(note ? { note } : {}) };
}

async function requestsOf(h: Harness, jobId: string): Promise<Array<{ step: string; unit: string }>> {
  return h.sql.query<{ step: string; unit: string }>(`SELECT "step", "unit" FROM "wiki_model_request" WHERE "job_id" = $1`, [jobId]).then((result) => result.rows);
}

const emptyClaims = {
  claudeSessions: 0, seen: 0, notes: 0, skipped: 0, overCap: 0, heldOut: 0, shown: 0, narrowed: 0, contradicted: 0, absent: 0, notDurable: 0, unanswered: 0, entries: 0, duplicates: 0,
};

test('the notes pass runs after the extraction for a session with notes alone, leaves the extraction\'s bytes and calls as they are, and reports every note', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await realFixture(h);
  const asked = h.model.hits.length;
  const notes = [
    'The upload test fails with ECONNREFUSED until the fixture returns the url it listens on.',
    'The fixture reads PORT when it is imported, so setting it afterwards changes nothing.',
    'Port 9000 is free on every machine this repository is tested on, without exception.',
    'The upload service retries three times before it gives up on the storage host.',
    'Task 12 is done and merged, and the second half of it starts after the review.',
    'The nightly build of the storage host takes about an hour and a half to finish.',
  ];
  const noted = await workedSession(h, fx, { notes });
  const heldOut = await workedSession(h, fx, { heldOut: true, notes: ['A note the held-out session wrote, which must stay out of every prompt.'] });
  const plain = await workedSession(h, fx);
  const skipped = await workedSession(h, fx, { notes: ['Too short.'] });
  const elsewhere = await workedSession(h, fx, { engine: 'codex' });

  h.model.answer = ({ prompt }) => {
    if (isExtraction(prompt)) return JSON.stringify([entryOf(fx, prompt, `PORT 在导入时读取 ${createHash('sha256').update(prompt).digest('hex').slice(0, 8)}`)]);
    if (isNotesPass(prompt)) {
      return JSON.stringify({
        notes: [
          { note: 'C1', outcome: 'shown', shownBy: [toolLineOf(prompt)] },
          { note: 'C2', outcome: 'narrowed', shownBy: [toolLineOf(prompt)] },
          { note: 'C3', outcome: 'contradicted', shownBy: [] },
          { note: 'C4', outcome: 'absent', shownBy: [] },
          { note: 'C5', outcome: 'not_durable', shownBy: [] },
        ],
        entries: [entryOf(fx, prompt, 'The fixture owes the test its url', 'C1'), entryOf(fx, prompt, 'PORT is read at import', 'C2')],
      });
    }
    return '{"verdict":"supported","reason":"the cited line says this"}';
  };
  const which = worker(h);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded');

  const run = await runRow(h, fx.runId);
  assert.equal(run.outcome, 'succeeded', String(run.error));
  const report = run.report as unknown as { claims: Record<string, number>; entries: Record<string, number>; ops: Record<string, number>; dossiers: number };
  assert.deepEqual(report.claims, {
    ...emptyClaims, claudeSessions: 4, seen: 8, skipped: 1, heldOut: 1, shown: 1, narrowed: 1, contradicted: 1, absent: 1, notDurable: 1, unanswered: 1, entries: 2,
  });
  assert.equal(report.dossiers, 5);
  assert.equal(report.entries.kept, 5, 'the report\'s entries stay the extraction\'s');
  assert.equal(report.ops.recorded, 7, 'its ops count with the extraction\'s');

  // One extraction per session, as without the pass, and one pass only for the session whose file carries a note.
  const requests = await requestsOf(h, fx.jobId);
  const all = [noted.id, heldOut.id, plain.id, skipped.id, elsewhere.id];
  assert.deepEqual(requests.filter((row) => row.step === 'extract').map((row) => row.unit).sort(), [...all].sort());
  assert.deepEqual(requests.filter((row) => row.step === 'claims').map((row) => row.unit), [noted.id], 'held out, no write, a write that says too little: no pass');

  // The extraction's prompts, byte for byte the ones a dossier with no notes makes; only the pass reads a note.
  const prompts = h.model.hits.slice(asked).map((hit) => hit.prompt);
  const context = { title: 'app', repo: { urlNorm: (await h.prisma.wikiSpace.findUniqueOrThrow({ where: { id: fx.spaceId } })).repoUrlNorm! }, topics: wikiMaintainTopicsOf([]) };
  const about = cutRunes(REPO.readme, WIKI_MAINTAIN_JOB.aboutMaxChars);
  const extractions = prompts.filter(isExtraction);
  assert.equal(extractions.length, all.length);
  for (const id of all) {
    const records = await loadDossierRecords(h.prisma as unknown as DossierReader, h.ownerId, id);
    const dossier = await buildDossier(h.prisma as unknown as DossierReader, records!, { literals: [] });
    assert.ok(extractions.includes(wikiMaintainPrompt(context, about, dossier.text)), `the extraction of ${id} is what it is without the pass`);
    assert.ok(!dossier.text.includes('claim:'));
  }
  assert.ok(extractions.every((prompt) => !notes.some((note) => prompt.includes(note))), 'no extraction reads a note');
  const passes = prompts.filter(isNotesPass);
  assert.equal(passes.length, 1);
  assert.ok(passes[0]!.includes(`C1 claim: ${notes[0]}`));
  assert.ok(prompts.every((prompt) => !prompt.includes('held-out session wrote')), 'the held-out note reached nothing');

  // The ops: the pass's name the write they came from, and the extraction's name none.
  const rows = await h.prisma.wikiChangesetOp.findMany({ where: { ownerId: h.ownerId, changeset: { spaceId: fx.spaceId } }, orderBy: { id: 'asc' } });
  assert.equal(rows.length, 7);
  const prompted = rows.filter((row) => row.promptedBy !== null);
  assert.deepEqual(prompted.map((row) => row.promptedBy), [{ eventId: noted.writes.get('note-1.md'), file: 'note-1.md' }, { eventId: noted.writes.get('note-2.md'), file: 'note-2.md' }]);
  assert.ok(rows.slice(0, 5).every((row) => row.promptedBy === null), 'the extraction\'s were recorded first');
  assert.ok(prompted.every((row) => row.verificationEvidence === 'readable' && (row.decision === 'auto_applied' || (row.decision === 'pending' && row.spotCheck))), 'they cite what happened');
});

test('a session\'s wiki_note reaches the pass whatever its engine, held out or not: its op names the row, and memory writes count apart', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await realFixture(h);
  const asked = h.model.hits.length;
  const keep = async (sessionId: string, text: string): Promise<string> => (await h.prisma.wikiNote.create({
    data: { spaceId: fx.spaceId, ownerId: h.ownerId, path: `session/${sessionId}`, text, contentSha256: createHash('sha256').update(text).digest('hex'), sessionId },
    select: { id: true },
  })).id;

  // A Codex session, which has no memory to write: this tool is how it speaks.
  const said = 'The upload test fails with ECONNREFUSED until the fixture returns the url it listens on.';
  const codex = await workedSession(h, fx, { engine: 'codex' });
  const codexNote = await keep(codex.id, said);
  // A session held out: the note is read, and what it wrote to memory is not.
  const heldOut = await workedSession(h, fx, { heldOut: true, notes: ['A note the held-out session wrote to memory, which must stay out of every prompt.'] });
  const heldOutNote = await keep(heldOut.id, 'The fixture reads PORT when it is imported, so setting it afterwards changes nothing.');
  // A file an import read is no session's claim, and another owner's row is not reachable by its id.
  await h.prisma.wikiNote.create({
    data: { spaceId: fx.spaceId, ownerId: h.ownerId, path: 'memory/imported.md', text: 'An imported note that no session wrote.', contentSha256: createHash('sha256').update('imported').digest('hex') },
  });
  const plain = await workedSession(h, fx);

  h.model.answer = ({ prompt }) => {
    if (isExtraction(prompt)) return '[]';
    if (isNotesPass(prompt)) {
      // Its own case file's: the prompt's example above it has a C1 too.
      const claim = /C1 claim: ([^\n]*)/u.exec(prompt.slice(prompt.lastIndexOf('==== CASE FILE ====')))![1]!;
      return JSON.stringify({
        notes: [{ note: 'C1', outcome: 'shown', shownBy: [toolLineOf(prompt)] }],
        entries: [entryOf(fx, prompt, `Checked: ${claim.slice(0, 40)}`, 'C1')],
      });
    }
    return '{"verdict":"supported","reason":"the cited line says this"}';
  };
  const which = worker(h);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded');

  const run = await runRow(h, fx.runId);
  assert.equal(run.outcome, 'succeeded', String(run.error));
  const { claims } = run.report as unknown as { claims: Record<string, number> };
  assert.deepEqual(claims, { ...emptyClaims, claudeSessions: 2, seen: 1, notes: 2, heldOut: 1, shown: 2, entries: 2 }, 'the notes do not count as memory writes');

  const requests = await requestsOf(h, fx.jobId);
  assert.deepEqual(requests.filter((row) => row.step === 'claims').map((row) => row.unit).sort(), [codex.id, heldOut.id].sort(), 'no pass for a session with no note');
  assert.ok(!requests.some((row) => row.step === 'claims' && row.unit === plain.id));
  const prompts = h.model.hits.slice(asked).map((hit) => hit.prompt);
  assert.ok(prompts.filter(isExtraction).every((prompt) => !prompt.includes(said)), 'no extraction reads a note');
  const passes = prompts.filter(isNotesPass);
  assert.ok(passes.some((prompt) => prompt.includes(`C1 claim: ${said}`)), 'the Codex session\'s note is in its file');
  assert.ok(prompts.every((prompt) => !prompt.includes('held-out session wrote to memory')), 'what it wrote to memory reached nothing');
  assert.ok(prompts.every((prompt) => !prompt.includes('An imported note that no session wrote')));

  const all = await h.prisma.wikiChangesetOp.findMany({ where: { ownerId: h.ownerId, changeset: { spaceId: fx.spaceId } } });
  const rows = all.filter((row) => row.promptedBy !== null);
  assert.deepEqual(rows.map((row) => (row.promptedBy as { noteId: string }).noteId).sort(), [codexNote, heldOutNote].sort());
  assert.ok(rows.every((row) => row.verificationEvidence === 'readable' && (row.decision === 'auto_applied' || (row.decision === 'pending' && row.spotCheck))), 'they cite what happened');
  const cited = rows.flatMap((row) => ((row.payload as { sources?: Array<{ kind: string }> }).sources ?? []).map((source) => source.kind));
  assert.ok(cited.length > 0 && !cited.includes('note'), 'the note is no source of its own entry');
});

test('a note\'s entry that says what the extraction just wrote sees it live at its verdict, and goes the way of a duplicate, counted in the report', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await realFixture(h);
  await workedSession(h, fx, { notes: ['The upload test fails with ECONNREFUSED until the fixture returns the url it listens on.'] });

  const verdicts: string[] = [];
  const written = 'PORT 在导入时读取，fixture 之后再设无效';
  const noted = 'PORT 在导入时读取，fixture 之后再设也无效';
  h.model.answer = ({ prompt }) => {
    if (isExtraction(prompt)) return JSON.stringify([entryOf(fx, prompt, written)]);
    if (isNotesPass(prompt)) {
      return JSON.stringify({
        notes: [{ note: 'C1', outcome: 'shown', shownBy: [toolLineOf(prompt)] }],
        entries: [entryOf(fx, prompt, noted, 'C1')],
      });
    }
    verdicts.push(prompt);
    // Asked of the note's op with the extraction's entry listed: only a live entry is, so this says it is live by now.
    return prompt.includes(noted) && prompt.includes(written)
      ? '{"verdict":"duplicate","duplicateOf":"E1","reason":"says what that entry says"}'
      : '{"verdict":"supported","reason":"the cited line says this"}';
  };
  const which = worker(h);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded');

  const rows = await h.prisma.wikiChangesetOp.findMany({ where: { ownerId: h.ownerId, changeset: { spaceId: fx.spaceId } }, orderBy: { id: 'asc' } });
  assert.equal(rows.length, 2);
  const [fromExtraction, fromNote] = rows as [typeof rows[number], typeof rows[number]];
  assert.equal(fromExtraction.promptedBy, null);
  assert.equal(fromExtraction.verificationVerdict, 'supported');
  const live = await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: fromExtraction.resultEntryId! } });
  assert.equal(live.status, 'active');
  assert.ok(fromNote.promptedBy !== null);
  assert.ok((fromNote.similar as Array<{ id: string }>).some((near) => near.id === live.id), 'recorded after it, it has the extraction\'s entry among its neighbours');
  assert.equal(verdicts.length, 2, 'one verdict for each');
  assert.equal(fromNote.verificationVerdict, 'duplicate', fromNote.verificationReason ?? '');
  assert.equal(fromNote.verificationDuplicateOf, live.id);
  assert.equal(fromNote.decision, 'rejected');
  assert.equal(fromNote.decisionReason, 'duplicate');
  const report = (await runRow(h, fx.runId)).report as unknown as { claims: Record<string, number>; ops: Record<string, number> };
  assert.equal(report.claims.entries, 1);
  assert.equal(report.claims.duplicates, 1);
  assert.equal(report.ops.recorded, 2);
  assert.equal(await h.prisma.wikiEntry.count({ where: { ownerId: h.ownerId, spaceId: fx.spaceId, status: 'active' } }), 1, 'no second live copy');
});

test('a notes pass the model gives no usable answer to leaves its notes unanswered, and the run and the extraction\'s ops go on', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await realFixture(h);
  const { id } = await workedSession(h, fx, { notes: ['The upload test fails with ECONNREFUSED until the fixture returns the url it listens on.'] });
  h.model.answer = ({ prompt }) => {
    if (isExtraction(prompt)) return JSON.stringify([entryOf(fx, prompt, 'PORT 在导入时读取')]);
    if (isNotesPass(prompt)) return 'I cannot make sense of this case.';
    return '{"verdict":"supported","reason":"the cited line says this"}';
  };
  const which = worker(h);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded');
  const run = await runRow(h, fx.runId);
  assert.equal(run.outcome, 'succeeded');
  const report = run.report as unknown as { claims: Record<string, number>; ops: Record<string, number> };
  assert.deepEqual(report.claims, { ...emptyClaims, claudeSessions: 1, seen: 1, unanswered: 1 });
  assert.equal(report.ops.recorded, 1);
  assert.deepEqual((await requestsOf(h, fx.jobId)).filter((row) => row.step === 'claims').map((row) => row.unit).sort(), [id, `${id}#retry`].sort(), 'asked once more, and no more');
});

test('three runs in a row that read 20 Claude sessions and saw no memory write tell the owner once, and the next streak once more', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  h.quiet.length = 0;
  const base = Date.parse('2026-11-05T00:00:00.000Z');
  let ended = 0;
  const end = async (claims: Record<string, number> | null, outcome: 'succeeded' | 'failed' = 'succeeded'): Promise<number> => {
    const jobId = randomUUID();
    await h.prisma.wikiMaintenanceRun.create({ data: { id: randomUUID(), spaceId: fx.spaceId, ownerId: h.ownerId, jobId, due: 'backlog', backlog: 1, pendingSessions: 1, startedAt: new Date(base) } });
    ended += 1;
    await finishWikiMaintenanceJob(h.prisma as unknown as PrismaService, h.maintenance, h.ownerId, fx.spaceId, jobId, {
      to: outcome === 'succeeded' ? fx.token : null,
      outcome,
      error: outcome === 'succeeded' ? null : 'the model went away',
      failureKind: outcome === 'succeeded' ? null : 'content',
      report: { ops: { refused: 0, recorded: 0 }, ...(claims ? { claims } : {}) },
    }, new Date(base + ended * 60_000));
    await new Promise((resolve) => setImmediate(resolve));
    return h.quiet.length;
  };
  const quiet = { ...emptyClaims, claudeSessions: 20 };

  assert.equal(await end(quiet), 0, 'one quiet run says nothing');
  assert.equal(await end(quiet), 0, 'nor do two');
  assert.equal(await end(quiet), 1, 'the third tells the owner');
  assert.deepEqual(h.quiet[0], { ownerId: h.ownerId, spaceId: fx.spaceId, title: 'app', runs: 3 });
  assert.equal(await end(quiet), 1, 'and the streak says no more');
  assert.equal(await end(quiet, 'failed'), 1, 'however it goes on');

  assert.equal(await end({ ...quiet, seen: 1 }), 1, 'a write ends the streak');
  assert.equal(await end(quiet), 1);
  assert.equal(await end(quiet), 1);
  assert.equal(await end({ ...quiet, claudeSessions: 19 }), 1, 'and so does a run that read too few to say');
  assert.equal(await end(quiet), 1);
  assert.equal(await end(quiet), 1);
  assert.equal(await end(null), 1, 'and a report from before the pass');
  assert.equal(await end(quiet), 1);
  assert.equal(await end(quiet), 1);
  assert.equal(await end(quiet), 2, 'the next streak is told once more, at its own third');
});

// ── A backfill: a run over the sessions somebody named (contract `maintenance.job.server.backfill`) ──

const NOTE = 'The upload test fails with ECONNREFUSED until the fixture returns the url it listens on.';
const SUPPORTED = '{"verdict":"supported","reason":"the cited line says this"}';

/** A space with nothing under way: a backfill waits for a run that has not ended, and the fixture's has not. */
async function backfillFixture(h: Harness, over: { activeEntries?: number } = {}): Promise<Fixture> {
  const fx = await realFixture(h, over);
  await h.sql.query('DELETE FROM "wiki_job" WHERE "id" = $1', [fx.jobId]);
  await h.sql.query('DELETE FROM "wiki_maintenance_run" WHERE "id" = $1', [fx.runId]);
  return fx;
}

/** The job the command makes, through the one thing it calls. */
async function backfill(h: Harness, fx: Fixture, sessions: Array<{ sessionId: string; noteIds?: string[] }>): Promise<{ jobId: string; runId: string }> {
  const answer = await requestWikiBackfill(h.prisma as unknown as PrismaService, {
    spaceId: fx.spaceId, reason: 'the spec reads these again', sessions: sessions.map((one) => ({ noteIds: [], ...one })),
  });
  assert.ok(answer.made, answer.made ? '' : answer.why);
  return answer;
}

/** A note `orbit wiki import` left in the space: the whole file, frontmatter and all. */
async function importedNote(h: Harness, fx: Fixture, path: string, body: string): Promise<string> {
  const text = `---\ntype: project\n---\n${body}\n`;
  const contentSha256 = createHash('sha256').update(text).digest('hex');
  return (await h.prisma.wikiNote.create({ data: { spaceId: fx.spaceId, ownerId: h.ownerId, path, text, contentSha256 }, select: { id: true } })).id;
}

/** An entry as the import left it: live and `auto`, its one revision citing the note and nothing else. */
async function entryFromNote(h: Harness, fx: Fixture, noteId: string, title: string): Promise<string> {
  const fields = { definition: 'x', boundaries: 'y' };
  const { id } = await h.prisma.wikiEntry.create({
    data: { ownerId: h.ownerId, spaceId: fx.spaceId, kind: 'concept', title, summary: 'What the import read in a note.', status: 'active', trust: 'auto', currentRevision: 1, fields, topics: [], anchors: [] },
    select: { id: true },
  });
  const revision = await h.prisma.wikiEntryRevision.create({
    data: { entryId: id, ownerId: h.ownerId, revision: 1, title, summary: 'What the import read in a note.', fields, topics: [], aliases: [], anchors: [], contentSha256: 'a'.repeat(64), authorKind: 'system' },
    select: { id: true },
  });
  await h.prisma.wikiSource.create({ data: { revisionId: revision.id, ownerId: h.ownerId, kind: 'note', ref: noteId, locator: { path: 'note.md' } } });
  return id;
}

/** What the model says to a notes pass over one note: shown by the failing test, as an entry titled so. */
const shownAs = (fx: Fixture, prompt: string, title: string): string => JSON.stringify({
  notes: [{ note: 'C1', outcome: 'shown', shownBy: [toolLineOf(prompt)] }],
  entries: [entryOf(fx, prompt, title, 'C1')],
});

const cursorRow = async (h: Harness, fx: Fixture): Promise<unknown> => (await h.sql.query('SELECT * FROM "wiki_cursor" WHERE "space_id" = $1', [fx.spaceId])).rows;
const dossierRows = async (h: Harness, fx: Fixture): Promise<unknown> => (await h.sql.query('SELECT * FROM "wiki_dossier" WHERE "space_id" = $1 ORDER BY "session_id"', [fx.spaceId])).rows;

test('a backfill reads the sessions it names and moves nothing else: no cursor, no document, no articles, no dossier, no extraction', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await backfillFixture(h);
  // A confirmed plan with sections never written: the ordinary run's documents step writes them (`handBackPlan`'s own case).
  await handBackPlan(h, fx);
  const named = await workedSession(h, fx, { notes: [NOTE] });
  const recorded = await workedSession(h, fx, { notes: ['The fixture reads PORT when it is imported, so setting it afterwards changes nothing.'] });
  const other = await workedSession(h, fx, { notes: ['A note of a session nobody named, which must reach no prompt.'] });
  // A session an ordinary run already handed out: what its row says of that is the ordinary run's to read.
  await h.prisma.wikiDossier.create({
    data: {
      spaceId: fx.spaceId, ownerId: h.ownerId, sessionId: recorded.id, hash: 'b'.repeat(64), sourceIds: [], tokens: 1, truncated: false,
      pageAt: fx.position.at, pageKind: fx.position.kind, pageRef: fx.position.ref,
    },
  });
  const cursor = await cursorRow(h, fx);
  const dossier = await dossierRows(h, fx);

  const { jobId, runId } = await backfill(h, fx, [{ sessionId: named.id }, { sessionId: recorded.id }]);
  h.model.answer = ({ prompt }) => (isNotesPass(prompt)
    ? shownAs(fx, prompt, `The fixture owes the test its url ${createHash('sha256').update(prompt).digest('hex').slice(0, 8)}`)
    : SUPPORTED);
  await pass(h, worker(h), async () => (await jobOf(h, jobId)).state === 'succeeded');

  const run = await runRow(h, runId);
  assert.equal(run.outcome, 'succeeded', String(run.error));
  assert.equal(run.due, null, 'no fact made it');
  const report = run.report as unknown as Record<string, unknown> & { claims: Record<string, number>; ops: Record<string, number>; entries: Record<string, number>; backfill: unknown; verification: Record<string, number> };
  assert.equal(report.sessions, 2);
  assert.equal(report.dossiers, 2);
  assert.deepEqual(report.claims, { ...emptyClaims, claudeSessions: 2, seen: 2, shown: 2, entries: 2 });
  assert.deepEqual(report.entries, { extracted: 0, kept: 0, dropped: 0, foreign: 0, principles: 0 }, 'no extraction');
  assert.equal(report.ops.recorded, 2);
  assert.equal(report.verification.verified, 2, 'its verdicts are the ordinary ones');
  assert.deepEqual(report.backfill, { reason: 'the spec reads these again', unread: [], heldBack: [] });
  assert.equal(report.docs, undefined, 'it never reached the documents');
  assert.equal(report.cursorAdvanced, undefined);
  assert.ok(report.anchors !== undefined, 'the anchors step is the ordinary one');

  // The requests: a pass and a verdict per note, for the named alone.
  const requests = await requestsOf(h, jobId);
  assert.deepEqual(requests.filter((row) => row.step === 'claims').map((row) => row.unit).sort(), [named.id, recorded.id].sort());
  assert.equal(requests.filter((row) => row.step === 'extract').length, 0);
  assert.equal(requests.filter((row) => row.step === 'verify').length, 2);
  assert.ok(h.model.hits.every((hit) => !hit.prompt.includes('nobody named')), `session ${other.id} was not read`);

  assert.deepEqual(await cursorRow(h, fx), cursor, 'the cursor row is as it was, to the last column');
  assert.deepEqual(await dossierRows(h, fx), dossier, 'a dossier row says what the extraction read: not one is written or made');
  assert.equal(await writtenSections(h, fx.spaceId), 0, 'no document');
  const jobs = await h.prisma.wikiJob.findMany({ where: { ownerId: h.ownerId, spaceId: fx.spaceId }, select: { kind: true } });
  assert.deepEqual(jobs.map((job) => job.kind), ['maintain'], 'no articles job, and no next round');
  assert.equal((await wikiMaintenanceRunsToday(h.prisma as unknown as PrismaService, h.ownerId, fx.spaceId)).used, 0, 'not one of the day\'s runs');
  const changesets = await h.prisma.wikiChangeset.findMany({ where: { ownerId: h.ownerId, spaceId: fx.spaceId }, select: { rationale: true, origin: true } });
  assert.ok(changesets.length > 0 && changesets.every((row) => row.origin === 'maintenance' && row.rationale!.includes('the spec reads these again')), 'each changeset says why');
});

test('an old entry of a note a backfill names gets what its op cites after a duplicate verdict, and says and trusts what it did; its close leaves that one', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await backfillFixture(h);
  const noteId = await importedNote(h, fx, 'memory/fixture_port.md', NOTE);
  const repeated = await entryFromNote(h, fx, noteId, 'Uploads wait on a handed-back address');
  const another = await entryFromNote(h, fx, noteId, 'A second reading of that very file');
  const { id } = await workedSession(h, fx);

  const { jobId, runId } = await backfill(h, fx, [{ sessionId: id, noteIds: [noteId] }]);
  const verdicts: string[] = [];
  h.model.answer = ({ prompt }) => {
    if (isNotesPass(prompt)) {
      assert.ok(prompt.includes(`C1 claim: ${NOTE}`), 'the note\'s body is what the session claimed');
      assert.ok(!prompt.includes('type: project'), 'and not its frontmatter');
      return shownAs(fx, prompt, 'Zzyzx quux frobnicate');
    }
    verdicts.push(prompt);
    return '{"verdict":"duplicate","duplicateOf":"E1","reason":"says what that entry says"}';
  };
  await pass(h, worker(h), async () => (await jobOf(h, jobId)).state === 'succeeded');

  const rows = await h.prisma.wikiChangesetOp.findMany({ where: { ownerId: h.ownerId, changeset: { spaceId: fx.spaceId } } });
  assert.equal(rows.length, 1);
  const op = rows[0]!;
  assert.deepEqual(op.promptedBy, { noteId, file: 'fixture_port.md' }, 'traced to the note');
  const similar = op.similar as Array<{ id: string; score: number }>;
  assert.deepEqual(similar.map((near) => near.id).slice(0, 2).sort(), [repeated, another].sort(), 'its entries, first, whatever their words');
  assert.ok(similar.slice(0, 2).every((near) => near.score < 0.3), 'no likeness of words would have found them');
  assert.equal(verdicts.length, 1);
  assert.ok(verdicts[0]!.includes('Uploads wait on a handed-back address'), 'the verifier is shown them');
  assert.equal(op.verificationVerdict, 'duplicate', op.verificationReason ?? '');
  assert.equal(op.verificationEvidence, 'readable');
  assert.equal(op.verificationDuplicateOf, similar[0]!.id);
  assert.equal(op.decision, 'rejected');
  assert.equal(op.decisionReason, 'duplicate');
  const report = (await runRow(h, runId)).report as unknown as { claims: Record<string, number> };
  assert.equal(report.claims.duplicates, 1);
  assert.equal(report.claims.entries, 1);

  const named = similar[0]!.id;
  const other = named === repeated ? another : repeated;
  const entry = await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: named } });
  assert.deepEqual([entry.status, entry.trust, entry.currentRevision], ['active', 'auto', 1], 'its content and its trust are as they were');
  assert.equal(await h.prisma.wikiEntryRevision.count({ where: { entryId: named } }), 1, 'and no revision was written');
  const sources = await h.prisma.wikiSource.findMany({ where: { revision: { entryId: named, revision: 1 }, state: 'live' }, select: { kind: true } });
  assert.deepEqual(sources.map((source) => source.kind).sort(), ['event', 'note'], 'the note, and what the op cited: its call, stored as its result');
  assert.deepEqual((await h.prisma.wikiSource.findMany({ where: { revision: { entryId: other } }, select: { kind: true } })).map((source) => source.kind), ['note'], 'the other is untouched');
  assert.equal(await h.prisma.wikiEntry.count({ where: { ownerId: h.ownerId, spaceId: fx.spaceId, status: 'active' } }), 2, 'no live copy');

  // The close: it reads the same sources, so the one the duplicate reached stands, and the other goes down.
  const read = await h.service.downgradeNoteEntries(h.ownerId, fx.spaceId);
  assert.deepEqual([read.examined, read.firstHand, read.noFirstHand, read.downgraded], [2, 1, 1, 0]);
  assert.deepEqual(read.entryIds, [other]);
  assert.equal((await h.service.downgradeNoteEntries(h.ownerId, fx.spaceId, { apply: true, reason: 'the backfill is over' })).downgraded, 1);
  assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: named } })).trust, 'auto');
  assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: other } })).trust, 'unreviewed');
});

test('a note\'s op is held to the note it names: a tool line that repeats it is not first-hand, and a session held out makes no pass', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await backfillFixture(h);
  const noteId = await importedNote(h, fx, 'saved.md', NOTE);
  const { id } = await workedSession(h, fx);
  await recordCall(h, id, 'Bash', { command: 'cat /tmp/saved-results.txt' }, `saved: ${NOTE}`);
  const held = await workedSession(h, fx, { heldOut: true });

  const { jobId, runId } = await backfill(h, fx, [{ sessionId: id, noteIds: [noteId] }, { sessionId: held.id, noteIds: [noteId] }]);
  h.model.answer = ({ prompt }) => {
    if (!isNotesPass(prompt)) return SUPPORTED;
    const line = /\n(L\d+) tool: \$ cat [^\n]*/u.exec(prompt)![1]!;
    return JSON.stringify({
      notes: [{ note: 'C1', outcome: 'shown', shownBy: [line] }],
      entries: [{ ...pitfall(fx, 'The saved results say so'), sources: [{ ref: line, quote: 'fails with ECONNREFUSED' }], note: 'C1' }],
    });
  };
  await pass(h, worker(h), async () => (await jobOf(h, jobId)).state === 'succeeded');

  const [op] = await h.prisma.wikiChangesetOp.findMany({ where: { ownerId: h.ownerId, changeset: { spaceId: fx.spaceId } } });
  assert.equal(op!.verificationEvidence, 'second_hand', 'it read the note again');
  assert.equal(op!.verificationVerdict, 'supported');
  assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: op!.resultEntryId! } })).trust, 'unreviewed');
  assert.deepEqual((await requestsOf(h, jobId)).filter((row) => row.step === 'claims').map((row) => row.unit), [id], 'held out: no pass, named or not');
  assert.equal(((await runRow(h, runId)).report as unknown as { claims: Record<string, number> }).claims.heldOut, 1);
});

test('what a backfill\'s breaker holds back it names, with no cursor to stop, and a session it could not read it names too', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await backfillFixture(h, { activeEntries: 100 });
  const notes = (session: string) => Array.from({ length: 6 }, (_, n) => `The ${session} session's note number ${n} says enough words about the upload test.`);
  const first = await workedSession(h, fx, { notes: notes('first') });
  const second = await workedSession(h, fx, { notes: notes('second') });
  const third = await workedSession(h, fx, { notes: notes('third') });
  const { jobId, runId } = await backfill(h, fx, [{ sessionId: first.id }, { sessionId: second.id }, { sessionId: third.id }]);
  // Gone between the command and the run: what it names has no cursor to come back to it.
  await h.prisma.session.update({ where: { id: third.id }, data: { deletedAt: new Date() } });
  const cursor = await cursorRow(h, fx);
  h.model.answer = ({ prompt }) => {
    if (!isNotesPass(prompt)) return SUPPORTED;
    const refs = Array.from({ length: 6 }, (_, n) => `C${n + 1}`);
    const who = createHash('sha256').update(prompt).digest('hex').slice(0, 8);
    return JSON.stringify({
      notes: refs.map((note) => ({ note, outcome: 'shown', shownBy: [toolLineOf(prompt)] })),
      entries: refs.map((note) => entryOf(fx, prompt, `Entry ${who} of ${note}`, note)),
    });
  };
  await pass(h, worker(h), async () => (await jobOf(h, jobId)).state === 'succeeded');

  const report = (await runRow(h, runId)).report as unknown as { ops: Record<string, number>; backfill: unknown; sessions: number; dossiers: number };
  assert.equal(report.ops.heldBackByBreaker, 6, 'the second session\'s, past the ten the breaker allows');
  assert.equal(report.ops.recorded, 6);
  assert.deepEqual(report.backfill, { reason: 'the spec reads these again', unread: [third.id], heldBack: [second.id] });
  assert.deepEqual([report.sessions, report.dossiers], [3, 2]);
  assert.deepEqual(await cursorRow(h, fx), cursor);
});

test('a backfill that fails counts against nothing: the cursor\'s streak, the day, a catch-up\'s pause; and one named wrongly is refused, not read as a run of the cursor', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await backfillFixture(h);
  const { id } = await workedSession(h, fx, { notes: [NOTE] });
  const cursor = await cursorRow(h, fx);
  h.maintenance.namedDossiers = (async () => {
    throw new WikiRefusalError({ code: 'WIKI_SCHEMA', message: 'the spec refuses this read' });
  }) as unknown as WikiMaintenance['namedDossiers'];
  try {
    for (let i = 0; i < 3; i += 1) {
      const { jobId, runId } = await backfill(h, fx, [{ sessionId: id }]);
      await pass(h, worker(h), async () => (await jobOf(h, jobId)).state === 'failed');
      const run = await runRow(h, runId);
      assert.deepEqual([run.outcome, run.failureKind], ['failed', 'content']);
    }
  } finally {
    h.maintenance.namedDossiers = WikiMaintenance.prototype.namedDossiers;
  }
  assert.deepEqual(await cursorRow(h, fx), cursor, 'no streak on the cursor');
  const prisma = h.prisma as unknown as PrismaService;
  assert.equal((await wikiMaintenanceRunsToday(prisma, h.ownerId, fx.spaceId)).used, 0);
  const catchUp = await wikiMaintenanceCatchUpOf(prisma, h.ownerId, fx.spaceId, new Date(Date.now() - 3 * 86_400_000), new Date());
  assert.deepEqual([catchUp.failures, catchUp.state], [0, 'active'], 'three failed backfills pause nothing');

  const runId = randomUUID();
  const jobId = randomUUID();
  await h.prisma.wikiMaintenanceRun.create({ data: { id: runId, spaceId: fx.spaceId, ownerId: h.ownerId, jobId, backlog: 0, pendingSessions: 0 } });
  await h.prisma.wikiJob.create({ data: { id: jobId, ownerId: h.ownerId, spaceId: fx.spaceId, kind: 'maintain', input: { runId, backfill: { reason: 'no sessions' } }, state: 'queued' } });
  await pass(h, worker(h), async () => (await jobOf(h, jobId)).state === 'failed');
  assert.match((await jobOf(h, jobId)).error ?? '', /names a backfill/u);
  assert.deepEqual(await cursorRow(h, fx), cursor, 'and not read as a run of the cursor');
});

test('a backfill\'s run does not end the streak of quiet runs that tells the owner memory writes stopped', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  h.quiet.length = 0;
  const base = Date.parse('2026-11-05T00:00:00.000Z');
  const quiet = { ...emptyClaims, claudeSessions: 20 };
  let ended = 0;
  const end = async (): Promise<void> => {
    const jobId = randomUUID();
    await h.prisma.wikiMaintenanceRun.create({ data: { id: randomUUID(), spaceId: fx.spaceId, ownerId: h.ownerId, jobId, due: 'backlog', backlog: 1, pendingSessions: 1, startedAt: new Date(base) } });
    ended += 1;
    await finishWikiMaintenanceJob(h.prisma as unknown as PrismaService, h.maintenance, h.ownerId, fx.spaceId, jobId, {
      to: fx.token, outcome: 'succeeded', report: { ops: { refused: 0, recorded: 0 }, claims: quiet },
    }, new Date(base + ended * 60_000));
    await new Promise((resolve) => setImmediate(resolve));
  };
  await end();
  await end();
  await h.prisma.wikiMaintenanceRun.create({
    data: {
      id: randomUUID(), spaceId: fx.spaceId, ownerId: h.ownerId, jobId: randomUUID(), due: null, backlog: 0, pendingSessions: 0,
      startedAt: new Date(base), endedAt: new Date(base + 150_000), outcome: 'succeeded', report: { claims: { ...quiet, seen: 5 } },
    },
  });
  await end();
  assert.equal(h.quiet.length, 1, 'the third quiet run tells the owner, the backfill between them no part of it');
});

test('a session a backfill read that gets new records is read by the next ordinary run, its extraction too, and its note again goes the way of a duplicate', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await backfillFixture(h);
  const { id } = await workedSession(h, fx, { notes: [NOTE] });
  const title = 'The fixture owes the test its url';
  const first = await backfill(h, fx, [{ sessionId: id }]);
  h.model.answer = ({ prompt }) => (isNotesPass(prompt) ? shownAs(fx, prompt, title) : SUPPORTED);
  await pass(h, worker(h), async () => (await jobOf(h, first.jobId)).state === 'succeeded');
  const live = await h.prisma.wikiEntry.findFirstOrThrow({ where: { ownerId: h.ownerId, spaceId: fx.spaceId, title } });
  assert.deepEqual([live.status, live.trust], ['active', 'auto']);
  assert.equal(await h.prisma.wikiDossier.count({ where: { spaceId: fx.spaceId, sessionId: id } }), 0, 'a backfill records nothing of what an extraction has read');

  // New records of the session: an ordinary run's facts, whatever the backfill read.
  await recordCall(h, id, 'Bash', { command: 'go test ./upload/...' }, 'ok  	example.com/app/upload	0.301s');
  const next = await runAgain(h, fx);
  const verdicts: string[] = [];
  h.model.answer = ({ prompt }) => {
    if (isExtraction(prompt)) {
      assert.ok(prompt.includes('go test ./upload/'), 'the extraction reads the new record');
      return '[]';
    }
    if (isNotesPass(prompt)) return shownAs(fx, prompt, title);
    verdicts.push(prompt);
    return '{"verdict":"duplicate","duplicateOf":"E1","reason":"says what that entry says"}';
  };
  await pass(h, worker(h), async () => (await jobOf(h, next.jobId)).state === 'succeeded');

  const requests = await requestsOf(h, next.jobId);
  assert.deepEqual(requests.filter((row) => row.step === 'extract').map((row) => row.unit), [id], 'its extraction was not skipped');
  assert.deepEqual(requests.filter((row) => row.step === 'claims').map((row) => row.unit), [id], 'and its notes are checked again');
  const report = (await runRow(h, next.runId)).report as unknown as { unchanged: number; claims: Record<string, number> };
  assert.equal(report.unchanged, 0);
  assert.equal(report.claims.duplicates, 1);
  assert.equal(verdicts.length, 1);
  const again = await h.prisma.wikiChangesetOp.findFirstOrThrow({ where: { ownerId: h.ownerId, changeset: { jobId: next.jobId } } });
  assert.deepEqual([again.verificationVerdict, again.verificationDuplicateOf, again.decision], ['duplicate', live.id, 'rejected']);
  assert.equal(await h.prisma.wikiEntry.count({ where: { ownerId: h.ownerId, spaceId: fx.spaceId, status: 'active', title } }), 1, 'no second live copy');
  const stands = await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: live.id } });
  assert.deepEqual([stands.trust, stands.currentRevision], ['auto', live.currentRevision]);
});

test('a backfill\'s end makes the round a due space owes, ahead of the next batch: the two take turns', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await backfillFixture(h);
  const { id } = await workedSession(h, fx, { notes: [NOTE] });
  // A session that came to rest two days ago, not named: its space is due by age, whatever the backfill does.
  const waiting = await workedSession(h, fx);
  await h.prisma.session.update({ where: { id: waiting.id }, data: { lastTurnAt: new Date(Date.now() - 2 * 86_400_000) } });
  const { jobId } = await backfill(h, fx, [{ sessionId: id }]);
  h.model.answer = ({ prompt }) => (isNotesPass(prompt) ? shownAs(fx, prompt, 'The fixture owes the test its url') : SUPPORTED);
  await pass(h, worker(h), async () => (await jobOf(h, jobId)).state === 'succeeded');

  const round = await h.prisma.wikiJob.findFirstOrThrow({ where: { ownerId: h.ownerId, spaceId: fx.spaceId, kind: 'maintain', id: { not: jobId } }, select: { id: true, input: true } });
  assert.equal((round.input as { backfill?: unknown }).backfill, undefined, 'a run of the cursor');
  const run = await h.prisma.wikiMaintenanceRun.findFirstOrThrow({ where: { ownerId: h.ownerId, spaceId: fx.spaceId, jobId: round.id } });
  assert.equal(run.due, 'age', 'made by what its facts say');
  const next = await requestWikiBackfill(h.prisma as unknown as PrismaService, { spaceId: fx.spaceId, reason: 'the next batch', sessions: [{ sessionId: id, noteIds: [] }] });
  assert.ok(!next.made && /has not ended/u.test(next.why), 'and the next batch waits for it');
});

test('a worker stopped between a backfill\'s verdicts hands it back: the replay reads the same sessions, asks nothing again, records nothing twice, and each op gets its verdict once', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await backfillFixture(h);
  const { id } = await workedSession(h, fx, {
    notes: [NOTE, 'The fixture reads PORT when it is imported, so setting it afterwards changes nothing.', 'Port 9000 is free on every machine this repository is tested on, without exception.'],
  });
  const cursor = await cursorRow(h, fx);
  const { jobId, runId } = await backfill(h, fx, [{ sessionId: id }]);
  const refs = ['C1', 'C2', 'C3'];
  h.model.answer = ({ prompt }) => (isNotesPass(prompt)
    ? JSON.stringify({
      notes: refs.map((note) => ({ note, outcome: 'shown', shownBy: [toolLineOf(prompt)] })),
      entries: refs.map((note) => entryOf(fx, prompt, `Replayed entry of ${note}`, note)),
    })
    : SUPPORTED);
  let asked = 0;
  let holding = false;
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.model.hold = async (hit) => {
    if (isNotesPass(hit.prompt)) return;
    asked += 1;
    if (asked < 2) return;
    holding = true;
    await released;
  };
  const first = worker(h);
  await pass(h, first, async () => holding && (await ownVerdicts(h, jobId)).verdicts === 1);
  await first.executor.onModuleDestroy();
  await first.queue.onModuleDestroy();
  release();
  h.model.hold = async () => undefined;
  assert.equal((await jobOf(h, jobId)).state, 'queued', 'handed back');
  const changesets = await h.prisma.wikiChangeset.count({ where: { ownerId: h.ownerId, jobId } });
  assert.ok(changesets > 0);

  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, jobId)).state));
  assert.equal((await jobOf(h, jobId)).state, 'succeeded', (await jobOf(h, jobId)).error ?? '');
  assert.deepEqual(await ownVerdicts(h, jobId), { verdicts: 3, waiting: 0 });
  assert.equal(await h.prisma.wikiChangeset.count({ where: { ownerId: h.ownerId, jobId } }), changesets, 'nothing recorded twice');
  assert.equal(await h.prisma.wikiEntry.count({ where: { ownerId: h.ownerId, spaceId: fx.spaceId, title: { startsWith: 'Replayed entry of' } } }), 3);
  assert.deepEqual((await requestsOf(h, jobId)).filter((row) => row.step === 'claims').map((row) => row.unit), [id], 'its one question, answered from the row the first attempt made');
  const report = (await runRow(h, runId)).report as unknown as { ops: Record<string, number>; claims: Record<string, number>; verification: Record<string, number>; sessions: number };
  assert.deepEqual([report.sessions, report.ops.recorded, report.ops.refused, report.claims.shown, report.claims.entries, report.verification.verified], [1, 3, 0, 3, 3, 3], 'the report counts each once');
  assert.deepEqual(await cursorRow(h, fx), cursor);
});

// ── The breaker ─────────────────────────────────────────────────────────────────────────────────

test('the breaker holds back the ops of the first page that does not fit and stops the cursor where that page starts', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  // 100 live entries is the breaker's floor: ten of them may change, and the model offers more.
  const fx = await fixture(h, { activeEntries: 100 });
  h.model.answer = extractor(fx, 6);
  h.maintenance.dossierPage = (async () => pageOf(fx)) as unknown as WikiMaintenance['dossierPage'];

  const which = worker(h);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded');

  const run = await runRow(h, fx.runId);
  const report = run.report as Record<string, unknown>;
  const ops = report.ops as Record<string, number>;
  assert.equal(ops.heldBackByBreaker, 0, 'the page\'s six entries fit in the ten the run may change');
  const stored = await h.prisma.wikiEntry.count({ where: { ownerId: h.ownerId, spaceId: fx.spaceId, status: 'active' } });
  assert.equal(stored, 106, 'the six the run proposed are live');
});

test('a run whose second page does not fit holds it back and stops the cursor there', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { activeEntries: 100 });
  h.model.answer = extractor(fx, 6);
  // Two pages: the first fits in the ten the breaker allows, the second's six do not.
  let pages = 0;
  const first = pageOf(fx) as Record<string, unknown>;
  const second = {
    ...(pageOf(fx) as Record<string, unknown>),
    from: fx.token, cursor: fx.token, more: false,
    dossiers: [dossier(fx, 'session-3', 6, false, 2), dossier(fx, 'session-4', 0, true, 2)].filter(() => true),
  };
  h.maintenance.dossierPage = (async () => {
    pages += 1;
    return pages === 1 ? { ...first, more: true, cursor: fx.token } : second;
  }) as unknown as WikiMaintenance['dossierPage'];

  const which = worker(h);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded');

  const run = await runRow(h, fx.runId);
  const report = run.report as Record<string, unknown>;
  const ops = report.ops as Record<string, number>;
  assert.equal(ops.heldBackByBreaker, 6, 'the second page\'s six ops are held back');
  assert.equal(ops.recorded, 6, 'the first page\'s six ops were proposed');
  // The cursor stops where the held-back page starts: the advance never passed the page it held back.
  const cursor = await h.prisma.wikiCursor.findFirstOrThrow({ where: { spaceId: fx.spaceId, source: 'facts' } });
  const before = cursor.positionAt;
  assert.ok(before === null || before.getTime() <= fx.position.at.getTime(), 'the cursor did not pass the held-back page');
});

// ── Failure ─────────────────────────────────────────────────────────────────────────────────────

test('a repository operation the runner never answers is the platform\'s: the job is queued again and nothing is counted', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  h.model.answer = extractor(fx, 1);
  h.maintenance.dossierPage = (async () => pageOf(fx)) as unknown as WikiMaintenance['dossierPage'];

  const which = worker(h, { repoWaitMs: 200 });
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'queued' && (await jobOf(h, fx.jobId)).failure_kind === 'infra',
    { failSnapshot: true });

  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'queued', 'the platform\'s failure is tried again');
  assert.equal(job.failure_kind, 'infra');
  assert.match(job.error ?? '', /REPO_OP_FAILED|REPO_OP_WAIT|snapshot of origin\/main/u);
  const run = await runRow(h, fx.runId);
  assert.equal(run.outcome, null, 'the run is not ended by a failure of the platform');
  assert.equal(run.endedAt, null);
  const cursor = await h.prisma.wikiCursor.findFirstOrThrow({ where: { spaceId: fx.spaceId, source: 'facts' } });
  assert.equal(cursor.consecutiveFailures, 0, 'an infrastructure failure is not counted against the space');
});

test('a refusal of the run\'s own ends it failed, counts it against the space and fails the job as content', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  h.model.answer = extractor(fx, 1);
  h.maintenance.dossierPage = (async () => {
    throw new WikiRefusalError({ code: 'WIKI_CURSOR_INVALID', message: 'the page names no position this space handed out' });
  }) as unknown as WikiMaintenance['dossierPage'];

  const which = worker(h);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'failed');

  const job = await jobOf(h, fx.jobId);
  assert.equal(job.failure_kind, 'content');
  assert.match(job.error ?? '', /dossiers could not be read/u);
  const run = await runRow(h, fx.runId);
  assert.equal(run.outcome, 'failed');
  assert.equal(run.failureKind, 'content');
  assert.ok(run.endedAt);
  const cursor = await h.prisma.wikiCursor.findFirstOrThrow({ where: { spaceId: fx.spaceId, source: 'facts' } });
  assert.equal(cursor.consecutiveFailures, 1, 'a failure of the work is counted against the space');
});

// ── An anchor check's write that takes seconds (2026-10-16 and 2026-10-17, P2028) ─────────────

/**
 * Hold one entry's row from a connection of the case's own — FOR SHARE, which the plain UPDATE of an anchor check
 * waits on — until `ms` after that UPDATE begins to wait, then let it go: one statement of the entry's anchor-check
 * transaction takes `ms`. That is what the canary's two failed runs met (6e62f826 at 16:37:35, 34cadf93 at 02:38:31):
 * one statement of one entry's transaction ran past Prisma's 5 s, and the next one, `wikiEntry.findFirst`, found the
 * transaction expired (5000 ms, 6674 and 6002 ms passed). The lock is the controllable way to make that statement
 * slow here; production logged no lock wait. `waited` answers how long the UPDATE was held.
 */
async function holdEntryWrite(entryId: string, ms: number): Promise<{ waited: Promise<number>; release: () => Promise<void> }> {
  const holder = new Client({ connectionString: URL_, connectionTimeoutMillis: 5_000 });
  const watcher = new Client({ connectionString: URL_, connectionTimeoutMillis: 5_000 });
  await holder.connect();
  await watcher.connect();
  const { rows: [{ pid }] } = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS "pid"');
  await holder.query('BEGIN');
  await holder.query('SELECT 1 FROM "wiki_entry" WHERE "id" = $1 FOR SHARE', [entryId]);
  let released = false;
  const release = async (): Promise<void> => {
    if (released) return;
    released = true;
    await holder.query('ROLLBACK').catch(() => undefined);
    await holder.end().catch(() => undefined);
    await watcher.end().catch(() => undefined);
  };
  const waited = (async () => {
    while (!released) {
      const { rows: [row] } = await watcher.query<{ n: number }>(
        'SELECT count(*)::int AS "n" FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids("pid"))', [pid],
      );
      if (row.n > 0) {
        const from = Date.now();
        await delay(ms);
        await release();
        return Date.now() - from;
      }
      await delay(20);
    }
    return -1;
  })().catch(() => -1);
  return { waited, release };
}

/** Three entries' anchors: one path each, which the runner this spec plays finds verified. */
const THREE_PATHS = [1, 2, 3].map(() => [{ type: 'path', path: ANCHOR_REPO.file }]);

test('an anchor check whose write waits six seconds is recorded: its transaction has a changeset\'s budget, not Prisma\'s 5 s (the canary\'s runs 6e62f826 and 34cadf93)', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  // No dossiers: the anchors step is what this case is about.
  h.maintenance.dossierPage = (async () => ({ ...(pageOf(fx) as Record<string, unknown>), facts: 0, dossiers: [] })) as unknown as WikiMaintenance['dossierPage'];
  const ids = await anchoredEntries(h, fx.spaceId, '0b5e5000', THREE_PATHS);
  const hold = await holdEntryWrite(ids[1]!, 6_000);
  try {
    await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), { checkAnchor: checkAnchorAgainstRepo });
  } finally {
    await hold.release();
  }
  const waited = await hold.waited;
  assert.ok(waited > 5_000, `the entry's UPDATE was held ${waited} ms: past the 5 s Prisma gives a transaction by default`);

  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', `the anchor check's transaction expired: ${job.error ?? ''}`);
  for (const id of ids) {
    const entry = await h.prisma.wikiEntry.findFirstOrThrow({ where: { id }, select: { anchorState: true } });
    assert.equal(entry.anchorState, 'verified', `entry ${id} is checked`);
  }
  const run = await runRow(h, fx.runId);
  assert.equal(run.outcome, 'succeeded', run.error ?? '');
  assert.deepEqual((run.report as { anchors?: unknown }).anchors, { entries: 3, changed: 0, missing: 0, skipped: 0 });
  const cursor = await h.prisma.wikiCursor.findFirstOrThrow({ where: { spaceId: fx.spaceId, source: 'facts' } });
  assert.equal(cursor.consecutiveFailures, 0, 'nothing is counted against the space');
});

test('an anchor check held past its budget times out as P2028, which is the platform\'s: the job is queued again, nothing is counted, and the replay checks what is left', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  h.maintenance.dossierPage = (async () => ({ ...(pageOf(fx) as Record<string, unknown>), facts: 0, dossiers: [] })) as unknown as WikiMaintenance['dossierPage'];
  const ids = await anchoredEntries(h, fx.spaceId, '0b5e5001', THREE_PATHS);
  const play: RunnerPlay = { checkAnchor: checkAnchorAgainstRepo };
  const which = worker(h);
  // Past even a changeset's budget: the transaction is closed under the check, and the next statement says so.
  const hold = await holdEntryWrite(ids[1]!, 16_000);
  try {
    // One claim and no other, so the row is read as the timed-out attempt left it, before a pass takes it again.
    await which.executor.runOnce();
    const deadline = Date.now() + 90_000;
    while ((await jobOf(h, fx.jobId)).state === 'running') {
      assert.ok(Date.now() < deadline, 'the attempt did not end');
      await which.queue.runOnce();
      await runRepoOps(h, play);
      await delay(25);
    }
  } finally {
    await hold.release();
  }
  const waited = await hold.waited;
  assert.ok(waited > 15_000, `the entry's UPDATE was held ${waited} ms: past the transaction's 15 s`);

  const first = await jobAfterStop(h, fx.jobId);
  assert.equal(first.state, 'queued', `a transaction the database closed under the run is the platform's to retry: ${first.error ?? ''}`);
  assert.equal(first.failure_kind, 'infra');
  assert.equal(first.attempts, 1, 'the attempt is counted like any infra failure, and backed off');
  assert.match(first.error ?? '', /^anchors: [\s\S]*wikiEntry\.findFirst\(\)[\s\S]*expired transaction[\s\S]*timeout for this transaction was 15000 ms/u);
  assert.ok(runLog.some((line) => line.startsWith('stopped at anchors (infra): ')), runLog.join('\n'));
  const open = await runRow(h, fx.runId);
  assert.deepEqual({ outcome: open.outcome, endedAt: open.endedAt, failureKind: open.failureKind }, { outcome: null, endedAt: null, failureKind: null }, 'the run is not ended');
  const before = await h.prisma.wikiCursor.findFirstOrThrow({ where: { spaceId: fx.spaceId, source: 'facts' } });
  assert.equal(before.consecutiveFailures, 0, 'an infrastructure failure is not counted against the space');
  // The entry before the held one committed its own transaction; the held one rolled back whole, and the one after it was never reached.
  const states = await Promise.all(ids.map(async (id) => (await h.prisma.wikiEntry.findFirstOrThrow({ where: { id }, select: { anchorState: true } })).anchorState));
  assert.deepEqual(states, ['verified', 'unchecked', 'unchecked']);

  // The replay: the entry checked at this commit is left alone, the other two are checked, and the report counts each once.
  await pass(h, which, async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), play);
  const job = await jobAfterStop(h, fx.jobId);
  assert.deepEqual({ state: job.state, attempts: job.attempts }, { state: 'succeeded', attempts: 1 }, job.error ?? '');
  assert.equal(await anchorsSent(h, fx.jobId), 3 + 2, 'the replay sends the two entries the timeout left unchecked, and not the one it had recorded');
  const run = await runRow(h, fx.runId);
  assert.equal(run.outcome, 'succeeded', run.error ?? '');
  assert.deepEqual((run.report as { anchors?: unknown }).anchors, { entries: 3, changed: 0, missing: 0, skipped: 0 });
  const ended = await h.prisma.wikiCursor.findFirstOrThrow({ where: { spaceId: fx.spaceId, source: 'facts' } });
  assert.equal(ended.consecutiveFailures, 0);
});

// ── Stopping (2026-10-09) ───────────────────────────────────────────────────────────────────────

/** The job's row as a stop leaves it: where it is, whether a retry was put off, and what it counted and said. */
async function jobAfterStop(h: Harness, jobId: string): Promise<{ state: string; next_attempt_at: Date | null; attempts: number; failure_kind: string | null; error: string | null }> {
  return (await h.sql.query(
    'SELECT "state", "next_attempt_at", "attempts", "failure_kind", "error" FROM "wiki_job" WHERE "id" = $1', [jobId],
  )).rows[0];
}

async function repoOpsOf(h: Harness, jobId: string): Promise<Array<{ id: string; kind: string }>> {
  return (await h.sql.query<{ id: string; kind: string }>('SELECT "id", "kind" FROM "wiki_repo_op" WHERE "job_id" = $1 ORDER BY "created_at", "id"', [jobId])).rows;
}

test('a worker that stops while the documents step waits for a read hands the job back: the run is not settled, no REPO_OP_FAILED, no read asked again, nothing counted (design §5.4)', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  // No dossiers: the run goes through to the documents step, which is where it reads files.
  h.maintenance.dossierPage = (async () => ({ ...(pageOf(fx) as Record<string, unknown>), facts: 0, dossiers: [] })) as unknown as WikiMaintenance['dossierPage'];
  // The plan its owner confirmed: one document, its overview and a section of the code the step reads through the runner.
  const empty = { docs: [], code: [], contracts: [], sessions: null };
  await h.prisma.wikiPlan.create({
    data: {
      spaceId: fx.spaceId, ownerId: h.ownerId, version: 1, status: 'confirmed', origin: 'owner', authorUserId: h.ownerId,
      confirmedByUserId: h.ownerId, confirmedAt: new Date(), docsMin: 1, docsMax: 10, gate: {},
      categories: [{ key: 'dev', title: 'Development', question: 'How it works', forAgents: true }],
      docs: {
        create: [{
          position: 0, category: 'dev', slug: 'app', title: '应用', question: '应用怎么启动？',
          audience: ['新加入的开发者'], scopeIn: ['入口'], lengthMin: 400, lengthMax: 4000,
          sections: {
            create: [
              { position: 0, key: 'overview', title: '总览', kind: 'overview', covers: '这篇讲应用怎么启动。', length: 300, sources: empty },
              { position: 1, key: 'main', title: '入口', kind: 'flow', covers: 'main 做什么。', length: 400, sources: { ...empty, code: [{ path: 'src/app.go', symbols: ['main'] }] } },
            ],
          },
        }],
      },
    },
  });
  h.model.answer = (hit) => writerAnswer(hit.prompt);
  const first = worker(h, { repoWaitMs: 60_000 });
  // Run until the documents step waits on its read: the runner answers everything else, and never that.
  await pass(h, first, async () => (await repoOpsOf(h, fx.jobId)).some((op) => op.kind === 'read'), { holdReads: true });
  const before = await repoOpsOf(h, fx.jobId);

  // SIGTERM: the worker stops, and the read's wait is cancelled with it.
  await first.executor.onModuleDestroy();
  await first.queue.onModuleDestroy();
  await delay(300);
  const run = await runRow(h, fx.runId);
  assert.deepEqual(
    {
      ...(await jobAfterStop(h, fx.jobId)),
      run: run.outcome,
      docs: (run.report as { docs?: { error?: string } } | null)?.docs?.error ?? null,
      asked: (await repoOpsOf(h, fx.jobId)).slice(before.length).map((op) => op.kind),
    },
    { state: 'queued', next_attempt_at: null, attempts: 0, failure_kind: null, error: WIKI_JOB_HANDED_BACK, run: null, docs: null, asked: [] },
    'the job is handed back — the run not settled, nothing counted, no REPO_OP_FAILED — and asks the runner for nothing more',
  );
  // What the space's health line reads meanwhile (maintenance.health): the run still under way, no failure and no
  // streak — the hand-back writes no run row and no cursor.
  const { maintenance: health } = await new WikiHealth(h.prisma as unknown as PrismaService).read(h.ownerId, fx.spaceId);
  assert.deepEqual(
    { look: health.look, consecutiveFailures: health.consecutiveFailures, lastFailure: health.lastFailure, running: health.running?.jobId ?? null },
    { look: 'running', consecutiveFailures: 0, lastFailure: null, running: fx.jobId },
    'the health line shows the run under way, and nothing of the stop counts against the space',
  );

  // The next worker takes the job over, and its replay finishes the run. The attempt the stop cut short is not counted
  // (the owner's decision of 2026-10-09).
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state));
  const ended = await jobOf(h, fx.jobId);
  assert.equal(ended.state, 'succeeded', ended.error ?? '');
  assert.equal((await jobAfterStop(h, fx.jobId)).attempts, 0, 'the stop counted nothing');
  assert.equal((await runRow(h, fx.runId)).outcome, 'succeeded');
});

// ── The lease outliving a stall (2026-10-10) ─────────────────────────────────────────────────────

test('the lease this harness claims under outlives a two-second stall: the sweep finds nothing to take over', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  // The claim this spec's worker makes, made by hand so the sweep can be run in the same synchronous window
  // the loop resumes in — the call the next pass makes a moment later. Under the 400 ms lease this harness
  // used to claim under, the stall below spent it and that sweep took the job over: the row came back
  // 'queued', its attempt counted, LEASE_EXPIRED. The mechanism's own cases are wiki-jobs.pg.spec.ts's; what
  // this pins is the lease THIS spec's worker claims under.
  const [claimed] = await claimWikiJobs(h.prisma as unknown as PrismaService, {
    workerId: randomUUID(), kinds: ['maintain'], owners: [h.ownerId], limit: 1, leaseMs: HARNESS_LEASE_MS,
  });
  assert.equal(claimed?.id, fx.jobId, 'the fixture\'s job was not the one claimed');
  stallEventLoop(2_000);
  assert.deepEqual(
    await reclaimExpiredWikiJobs(h.prisma as unknown as PrismaService, 4), [],
    'a two-second stall spent the lease: the next pass would take the job over mid-run',
  );
  const { rows: [row] } = await h.sql.query<{ state: string; attempts: number; failure_kind: string | null }>(
    'SELECT "state", "attempts", "failure_kind" FROM "wiki_job" WHERE "id" = $1', [fx.jobId],
  );
  assert.deepEqual(row, { state: 'running', attempts: 0, failure_kind: null }, 'the stall cost the job its attempt');
});

test('a run whose event loop is blocked for two seconds keeps its lease: nothing is taken over and one attempt does all the writing', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  h.model.answer = extractor(fx, 2);
  h.maintenance.dossierPage = (async () => pageOf(fx)) as unknown as WikiMaintenance['dossierPage'];

  const which = worker(h);
  // The stall a loaded host produces by itself, here on demand: the run is claimed and under way — its lease
  // is held and its renewal is armed — and for two seconds no timer of this process fires. Spent right after
  // the claim, before the loop's next pass, nothing else of this process is waiting on a database answer
  // either, so what the block can spend is the lease and nothing else. Under the 400 ms lease this spec used
  // to claim with, the lease was spent by the time the loop came back and the pass that followed could take
  // the job over mid-run — the case above runs that sweep by hand and shows the row it leaves (queued,
  // attempts 1, LEASE_EXPIRED); here the lease outlasts the stall, so one attempt does all of it.
  await which.executor.runOnce();
  stallEventLoop(2_000);
  await pass(h, which, async () => (await jobOf(h, fx.jobId)).state === 'succeeded');

  const { rows: [job] } = await h.sql.query<{ attempts: number; failure_kind: string | null; error: string | null }>(
    'SELECT "attempts", "failure_kind", "error" FROM "wiki_job" WHERE "id" = $1', [fx.jobId],
  );
  assert.deepEqual(job, { attempts: 0, failure_kind: null, error: null }, 'the lease did not outlive the stall: the job was taken over');
  // And the one attempt is the whole run: its cursor advanced and nothing counted against the space.
  const run = await runRow(h, fx.runId);
  assert.equal(run.outcome, 'succeeded', run.error ?? '');
  const cursor = await h.prisma.wikiCursor.findFirstOrThrow({ where: { spaceId: fx.spaceId, source: 'facts' } });
  assert.equal(cursor.positionRef, fx.position.ref);
  assert.equal(cursor.consecutiveFailures, 0);
});

// ── A worker stopped mid-run: the report is the whole run's (contract `jobs.carry`) ─────────────

/**
 * The dossiers' reader as the server's own answers a run that is taken over: the fixture's page while the space's cursor
 * stands before it, and an empty page at the cursor once a run has moved it past — `dossierPage` starts at the
 * watermark, so a replay reads no dossier the attempt before it recorded.
 */
function readerAt(h: Harness, fixtures: readonly Fixture[]): WikiMaintenance['dossierPage'] {
  return (async (_ownerId: string, spaceId: string) => {
    const fx = fixtures.find((one) => one.spaceId === spaceId);
    assert.ok(fx, `no fixture holds space ${spaceId}`);
    const cursor = await h.prisma.wikiCursor.findFirstOrThrow({ where: { spaceId, source: 'facts' } });
    if (cursor.positionRef !== fx.position.ref) return pageOf(fx);
    return { ...(pageOf(fx) as Record<string, unknown>), from: fx.token, cursor: fx.token, more: false, facts: 0, dossiers: [] };
  }) as unknown as WikiMaintenance['dossierPage'];
}

/** The entry point's file at the snapshot's commit, as the runner reads it. */
const APP_GO = 'package app\n\n// main starts the service on the port its fixture hands it.\nfunc main() {\n\tserve(portFromFixture())\n}\n';

/**
 * The plan its owner confirmed for a hand-back case: an overview; the conventions, read from a project's records — the
 * owner's words about the fixture's port, which its coordinator heard; and the entry point, read from the repository.
 */
async function handBackPlan(h: Harness, fx: Fixture): Promise<void> {
  const coordinator = randomUUID();
  await h.sql.query(
    `INSERT INTO "session"("id","title","prompt","owner_id","creator_id","workspace_id","turn_state","dispatch_origin","updated_at")
     VALUES ($1,'the coordinator','p',$2,$2,$3,'IN_FLIGHT','USER',now())`,
    [coordinator, h.ownerId, fx.workspaceId],
  );
  const projectId = randomUUID();
  await h.sql.query(`INSERT INTO "project"("id","title","owner_id","coordinator_session_id","updated_at") VALUES ($1,'Fixture 端口',$2,$3,now())`, [projectId, h.ownerId, coordinator]);
  const spaceRow = await h.prisma.wikiSpace.findUniqueOrThrow({ where: { id: fx.spaceId }, select: { repoUrlNorm: true } });
  if (spaceRow.repoUrlNorm) {
    await h.sql.query(
      `INSERT INTO "project_codebase"("id","project_id","owner_id","canonical_repo_url","upstream_ref","integration_ref","ref_authority","updated_at")
       VALUES ($1,$2,$3,$4,'refs/heads/main','refs/heads/main','REMOTE',now())`,
      [randomUUID(), projectId, h.ownerId, `https://${spaceRow.repoUrlNorm}`],
    );
  }
  await h.sql.query(
    `INSERT INTO "conversation_turn"("id","session_id","seq","client_turn_id","content","status","kind","send_intent","created_at")
     VALUES ($1,$2,1,$3,$4,'ANSWERED','message','NEXT_TURN',now())`,
    [randomUUID(), coordinator, randomUUID(), '以后 fixture 里不要写死端口，一律从 fixture 的返回值里取，别的测试也照这样做。'],
  );
  const empty = { docs: [], code: [], contracts: [], sessions: null };
  await h.prisma.wikiPlan.create({
    data: {
      spaceId: fx.spaceId, ownerId: h.ownerId, version: 1, status: 'confirmed', origin: 'owner', authorUserId: h.ownerId,
      confirmedByUserId: h.ownerId, confirmedAt: new Date(), docsMin: 1, docsMax: 10, gate: {},
      categories: [{ key: 'dev', title: 'Development', question: 'How it works', forAgents: true }],
      docs: {
        create: [{
          position: 0, category: 'dev', slug: 'testing', title: '测试约定', question: '测试的端口怎么取？',
          audience: ['新加入的开发者'], scopeIn: ['fixture 的端口'], lengthMin: 400, lengthMax: 4000,
          sections: {
            create: [
              { position: 0, key: 'overview', title: '总览', kind: 'overview', covers: '这篇讲测试的端口。', length: 300, sources: empty },
              {
                position: 1, key: 'ports', title: '端口', kind: 'conventions', covers: 'fixture 的端口从哪里来。', length: 400,
                sources: {
                  ...empty,
                  sessions: {
                    projects: [projectId], since: null, until: null, keywords: ['fixture'], anchorPaths: [],
                    entryKinds: [], topics: [], evidence: 'the owner on where a test takes its port',
                  },
                },
              },
              { position: 2, key: 'main', title: '入口', kind: 'flow', covers: 'main 做什么。', length: 400, sources: { ...empty, code: [{ path: 'src/app.go', symbols: ['main'] }] } },
            ],
          },
        }],
      },
    },
  });
}

/** A run's report with its clock readings left out: what two runs of the same work on two spaces must agree on. */
function runTotals(report: unknown): Record<string, unknown> {
  const { seconds: _seconds, docs, ...rest } = (report ?? {}) as Record<string, unknown> & { docs?: Record<string, unknown> };
  if (!docs) return rest;
  const { seconds: _docSeconds, ...docRest } = docs;
  return { ...rest, docs: docRest };
}

/** The sections written in a space. */
async function writtenSections(h: Harness, spaceId: string): Promise<number> {
  return (await h.sql.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM "wiki_doc_section" x JOIN "wiki_doc" d ON d."id" = x."doc_id" WHERE d."space_id" = $1`, [spaceId])).rows[0].n;
}

/**
 * The calls a job made: its requests — of the steps named, or every one — each once, with the tokens they reported. Every
 * request of these cases answers, so each is a call.
 */
async function callsOf(h: Harness, jobId: string, steps?: readonly string[]): Promise<{ calls: number; input: number; output: number }> {
  const { rows: [row] } = await h.sql.query<{ calls: number; input: number; output: number }>(
    `SELECT count(*)::int AS "calls", COALESCE(sum("input_tokens"), 0)::int AS "input", COALESCE(sum("output_tokens"), 0)::int AS "output"
       FROM "wiki_model_request" WHERE "job_id" = $1 AND "state" = 'succeeded' AND ($2::text[] IS NULL OR "step" = ANY($2::text[]))`,
    [jobId, steps ? [...steps] : null]);
  return row;
}

test('a run\'s tokens are its own requests, each once: the documents\' calls are counted once, in the run\'s tokens and the step\'s (P10 round 93)', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  h.maintenance.dossierPage = readerAt(h, [fx]);
  await handBackPlan(h, fx);
  const extract = extractor(fx, 2);
  h.model.answer = (hit) => (hit.prompt.includes('==== CASE FILE ====') || hit.prompt.includes('## Your answer') ? extract(hit) : writerAnswer(hit.prompt));
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), { files: { 'src/app.go': APP_GO } });
  assert.equal((await jobOf(h, fx.jobId)).state, 'succeeded');
  const report = (await runRow(h, fx.runId)).report as { tokens: Record<string, number>; docs: { tokens: Record<string, number>; sections: Record<string, number> } };
  assert.deepEqual(report.docs.sections, { written: 3, unchanged: 0, failed: 0 }, 'the documents step made calls of its own');
  // The run's tokens: every request of the job, once — extraction, verification, the documents' sections.
  const all = await callsOf(h, fx.jobId);
  assert.deepEqual(report.tokens, { input: all.input, output: all.output, calls: all.calls }, 'the run\'s tokens are its requests\', each once');
  // The documents step's: its sections' requests and the plan proposal's, once — not again on top of the run's.
  const docs = await callsOf(h, fx.jobId, [...Object.values(WIKI_DOCS_BUILD_JOB.steps), WIKI_MAINTAIN_JOB.steps.planProposal]);
  assert.ok(docs.calls > 0);
  assert.deepEqual(report.docs.tokens, { input: docs.input, output: docs.output, calls: docs.calls }, 'the step\'s tokens are its requests\', each once');
});

test('a worker stopped in the documents step hands the run back, and the report the replay ends with is the whole run\'s', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fixtures: Fixture[] = [];
  h.maintenance.dossierPage = readerAt(h, fixtures);
  const play: RunnerPlay = { files: { 'src/app.go': APP_GO } };

  // What the run reports when nothing stops it.
  const straight = await fixture(h);
  fixtures.push(straight);
  await handBackPlan(h, straight);
  // The extraction and the verdicts the extractor's, every documents' prompt the writer's.
  const extract = extractor(straight, 2);
  h.model.answer = (hit) => (hit.prompt.includes('==== CASE FILE ====') || hit.prompt.includes('## Your answer') ? extract(hit) : writerAnswer(hit.prompt));
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, straight.jobId)).state), play);
  const whole = await jobOf(h, straight.jobId);
  assert.equal(whole.state, 'succeeded', whole.error ?? '');

  // The same run in a space of the same shape: every step up to the documents, the conventions written, and the entry
  // point's read of the repository held while the worker stops.
  const stopped = await fixture(h);
  fixtures.push(stopped);
  await handBackPlan(h, stopped);
  const first = worker(h);
  await pass(h, first, async () => (await writtenSections(h, stopped.spaceId)) === 1
    && (await repoOpsOf(h, stopped.jobId)).some((op) => op.kind === 'read'), { ...play, holdReads: true });
  // SIGTERM: the read's wait is cancelled with the worker, and the job is handed back.
  await first.executor.onModuleDestroy();
  await first.queue.onModuleDestroy();
  assert.deepEqual(await jobAfterStop(h, stopped.jobId), { state: 'queued', next_attempt_at: null, attempts: 0, failure_kind: null, error: WIKI_JOB_HANDED_BACK });

  // The next worker takes it over: it reads no dossier — the cursor stands past them — re-checks no anchor — each was
  // checked at this commit — and writes the entry point and the overview.
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, stopped.jobId)).state), play);
  const done = await jobOf(h, stopped.jobId);
  assert.equal(done.state, 'succeeded', done.error ?? '');
  assert.equal(await writtenSections(h, stopped.spaceId), 3);
  const report = (await runRow(h, stopped.runId)).report as Record<string, unknown>;
  // What the same run reports when nothing stops it, to the dossier, the op, the verdict, the anchor, the section and the call.
  assert.deepEqual(runTotals(report), runTotals((await runRow(h, straight.runId)).report), 'the stopped run reports what the straight one does');
  const job = (row: JobRow) => row.report as { advanced?: boolean; refused?: unknown[]; report?: unknown };
  assert.deepEqual([job(done).advanced, job(done).refused], [job(whole).advanced, job(whole).refused], 'the cursor the run moved, and what it had refused');
  assert.deepEqual(runTotals(job(done).report), runTotals(report), 'the job\'s report holds the run\'s');

  // The parts the attempt before the stop did, counted once each.
  assert.deepEqual([report.sessions, report.dossiers, report.offTopic, (report.ops as Record<string, number>).recorded, report.cursorAdvanced], [2, 2, 1, 3, true]);
  assert.equal((report.verification as Record<string, number>).verified, 3, 'the run\'s own verdicts, recorded before the stop');
  assert.deepEqual(report.anchors, { entries: 3, changed: 0, missing: 0, skipped: 0 }, 'the anchors checked before the stop are checked, not skipped');
  const docs = report.docs as { sections: Record<string, number>; affected: Record<string, number>; tokens: Record<string, number> };
  assert.deepEqual(docs.sections, { written: 3, unchanged: 0, failed: 0 }, 'the conventions written before the stop are written, once');
  assert.deepEqual([docs.affected.unwritten, docs.affected.total], [3, 3], 'every section the step took up, once');
  // Every call the run made, once: the requests of the job's attempts, the read the stop cut off asked again.
  const calls = await callsOf(h, stopped.jobId);
  assert.deepEqual(report.tokens, { input: calls.input, output: calls.output, calls: calls.calls });
  assert.equal(report.tokens && (report.tokens as Record<string, number>).calls, (await callsOf(h, straight.jobId)).calls);
  // The articles a run that recorded ops owes are asked by the whole run's report: the stopped run, whose ops were all
  // recorded before the stop, owes its space the articles job the straight run's end queued for its own.
  const articles = async (spaceId: string): Promise<number> => (await h.sql.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM "wiki_job" WHERE "space_id" = $1 AND "kind" = 'articles'`, [spaceId])).rows[0].n;
  assert.deepEqual([await articles(straight.spaceId), await articles(stopped.spaceId)], [1, 1]);
});

/** The run's own ops, by whether they have their verdict: the ops of its job's changesets. */
async function ownVerdicts(h: Harness, jobId: string): Promise<{ verdicts: number; waiting: number }> {
  return (await h.sql.query<{ verdicts: number; waiting: number }>(
    `SELECT count(*) FILTER (WHERE o."verification_verdict" IS NOT NULL)::int AS "verdicts",
            count(*) FILTER (WHERE o."decision" = 'verifying')::int AS "waiting"
       FROM "wiki_changeset_op" o JOIN "wiki_changeset" c ON c."id" = o."changeset_id" WHERE c."job_id" = $1`, [jobId])).rows[0];
}

/**
 * A run stopped while the call of its `held`-th verdict is in flight — the verdicts before it recorded — and taken over by
 * the next worker, beside what the same run reports on a space of the same shape when nothing stops it.
 */
async function stoppedInVerify(h: Harness, held: number): Promise<{ stopped: Fixture; whole: Record<string, unknown>; report: Record<string, unknown> }> {
  const fixtures: Fixture[] = [];
  h.maintenance.dossierPage = readerAt(h, fixtures);

  // What the run reports when nothing stops it.
  const straight = await fixture(h);
  fixtures.push(straight);
  h.model.answer = extractor(straight, 2);
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, straight.jobId)).state));
  assert.equal((await jobOf(h, straight.jobId)).state, 'succeeded');
  assert.deepEqual(await ownVerdicts(h, straight.jobId), { verdicts: 3, waiting: 0 });

  // The same run in a space of the same shape: its ops recorded and the cursor moved, the verdicts before the held one
  // recorded, and the held one's call in flight while the worker stops.
  const stopped = await fixture(h);
  fixtures.push(stopped);
  let asked = 0;
  let holding = false;
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.model.hold = async (hit) => {
    if (!hit.prompt.includes('## Your answer')) return;
    asked += 1;
    if (asked < held) return;
    holding = true;
    await released;
  };
  const first = worker(h);
  await pass(h, first, async () => holding && (await ownVerdicts(h, stopped.jobId)).verdicts === held - 1);
  await first.executor.onModuleDestroy();
  await first.queue.onModuleDestroy();
  release();
  h.model.hold = async () => undefined;
  assert.deepEqual(await jobAfterStop(h, stopped.jobId), { state: 'queued', next_attempt_at: null, attempts: 0, failure_kind: null, error: WIKI_JOB_HANDED_BACK });
  assert.deepEqual(await ownVerdicts(h, stopped.jobId), { verdicts: held - 1, waiting: 4 - held }, 'what the stop left waiting');

  // The next worker takes it over. It reads no dossier and records no op — the cursor stands past them — and verifies
  // the run's own ops all the same: they are its job's.
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, stopped.jobId)).state));
  assert.equal((await jobOf(h, stopped.jobId)).state, 'succeeded');
  return {
    stopped,
    whole: (await runRow(h, straight.runId)).report as Record<string, unknown>,
    report: (await runRow(h, stopped.runId)).report as Record<string, unknown>,
  };
}

test('a worker stopped between the run\'s own verdicts hands the run back, and the replay verifies the run\'s ops the stop left waiting: each gets its verdict, and the report counts each once', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const { stopped, whole, report } = await stoppedInVerify(h, 2);
  assert.deepEqual(await ownVerdicts(h, stopped.jobId), { verdicts: 3, waiting: 0 }, 'every op of the run\'s own has its verdict');
  assert.deepEqual([(report.ops as Record<string, number>).recorded, report.cursorAdvanced], [3, true], 'the ops the attempt before the stop recorded');
  // The verdicts are the run's, each once: the one recorded before the stop, carried, and the replay's two.
  assert.equal((report.verification as Record<string, number>).verified, 3);
  // And the whole report is the straight run's: the dossiers, the ops, the cursor, the verdicts, the anchors of the three
  // entries they made live, the documents and the calls. The op whose call the stop cut off is asked the same question
  // again, so the replay meets that call's request instead of making another.
  assert.deepEqual(runTotals(report), runTotals(whole), 'the stopped run reports what the straight one does');
  const calls = await callsOf(h, stopped.jobId);
  assert.deepEqual(report.tokens, { input: calls.input, output: calls.output, calls: calls.calls });
  assert.deepEqual(runLog.filter((line) => line.includes('already exists with a different call')), []);
});

test('a worker stopped on the call of an op whose neighbours the run\'s verdicts then made live: the replay\'s question is another, asked under the op\'s retry unit, and the op gets its verdict there', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const { stopped, whole, report } = await stoppedInVerify(h, 3);
  assert.deepEqual(await ownVerdicts(h, stopped.jobId), { verdicts: 3, waiting: 0 }, 'every op of the run\'s own has its verdict');
  assert.equal((report.verification as Record<string, number>).verified, 3, 'the two verdicts carried and the replay\'s, each once');
  // The third op's neighbours are the first two's entries: proposed when the page was read before the stop, and live once
  // their verdicts were in. The question the replay reads lists them, so it is not the one whose call the stop cut off: the
  // queue holds that call's answer under the op's id and hands it back to no other question, and the second pass asks the
  // op again under its retry unit — the question as the list reads it now.
  const ops = await h.prisma.wikiChangesetOp.findMany({ where: { ownerId: h.ownerId, changeset: { jobId: stopped.jobId } }, orderBy: { id: 'asc' }, select: { id: true } });
  const held = ops[2]!.id;
  const requests = (await h.sql.query<{ unit: string; state: string; request: { prompt: string } }>(
    `SELECT "unit", "state", "request" FROM "wiki_model_request" WHERE "job_id" = $1 AND "step" = 'verify'`, [stopped.jobId])).rows;
  assert.deepEqual(requests.map((row) => [row.unit, row.state]).sort(), [...ops.map((op) => [op.id, 'succeeded']), [`${held}#retry`, 'succeeded']].sort());
  const before = requests.find((row) => row.unit === held)!.request.prompt;
  const again = requests.find((row) => row.unit === `${held}#retry`)!.request.prompt;
  assert.ok(!before.includes('- E1: ') && again.includes('- E1: ') && again.includes('- E2: '), 'the replay\'s question lists the two entries the verdicts made live');
  assert.ok(!again.includes('## Your last answer was not taken'), 'nothing the model said was refused: the question changed');
  const refusedAsAsked = runLog.filter((line) => line.includes('already exists with a different call'));
  assert.equal(refusedAsAsked.length, 1, refusedAsAsked.join('\n'));
  assert.ok(refusedAsAsked[0]!.startsWith(`op ${held} (`) && refusedAsAsked[0]!.includes(`'verify/${held}'`), refusedAsAsked[0]);
  // Every call the run made, once: the question the stop cut off, answered after it, among them. The rest of the report is
  // the straight run's.
  const calls = await callsOf(h, stopped.jobId);
  assert.deepEqual(report.tokens, { input: calls.input, output: calls.output, calls: calls.calls });
  assert.equal(calls.calls, (whole.tokens as Record<string, number>).calls + 1);
  const { tokens: _tokens, ...rest } = runTotals(report);
  const { tokens: _wholeTokens, ...wholeRest } = runTotals(whole);
  assert.deepEqual(rest, wholeRest, 'the stopped run reports what the straight one does, but the one call more');
});

test('a worker stopped between two anchors operations hands the run back, and the report the replay ends with counts every entry checked once', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fixtures: Fixture[] = [];
  h.maintenance.dossierPage = readerAt(h, fixtures);
  // Two operations' worth of entries: listEntriesMax in the first, the rest in the second.
  const count = WIKI_ANCHOR_RULES.listEntriesMax + 50;
  const anchored = async (fx: Fixture): Promise<void> => {
    await h.prisma.wikiEntry.createMany({
      data: Array.from({ length: count }, (_, i) => ({
        ownerId: h.ownerId, spaceId: fx.spaceId, kind: 'concept', title: `anchored ${i}`, summary: 'a live entry',
        status: 'active', trust: 'auto', currentRevision: 1, fields: { definition: 'x', boundaries: 'y' }, topics: [],
        anchors: [{ type: 'path', path: ANCHOR_REPO.file }],
      })),
    });
  };
  const anchorsOpsOf = async (jobId: string): Promise<string[]> => (await h.sql.query<{ state: string }>(
    `SELECT "state" FROM "wiki_repo_op" WHERE "job_id" = $1 AND "kind" = 'anchors' ORDER BY "created_at", "id"`, [jobId])).rows.map((row) => row.state);

  // What the run reports when nothing stops it.
  const straight = await fixture(h);
  fixtures.push(straight);
  await anchored(straight);
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, straight.jobId)).state), { checkAnchor: checkAnchorAgainstRepo });
  assert.equal((await jobOf(h, straight.jobId)).state, 'succeeded');
  const whole = (await runRow(h, straight.runId)).report as Record<string, unknown>;
  assert.deepEqual(whole.anchors, { entries: count, changed: 0, missing: 0, skipped: 0 });

  // The same run in a space of the same shape: the first operation answered and recorded, the second held while the
  // worker stops.
  const stopped = await fixture(h);
  fixtures.push(stopped);
  await anchored(stopped);
  const play: RunnerPlay = { checkAnchor: checkAnchorAgainstRepo };
  const first = worker(h);
  await pass(h, first, async () => {
    const ops = await anchorsOpsOf(stopped.jobId);
    if (ops[0] === 'succeeded') play.holdAnchors = true;
    return ops.length === 2 && ops[1] === 'queued';
  }, play);
  await first.executor.onModuleDestroy();
  await first.queue.onModuleDestroy();
  assert.deepEqual(await jobAfterStop(h, stopped.jobId), { state: 'queued', next_attempt_at: null, attempts: 0, failure_kind: null, error: WIKI_JOB_HANDED_BACK });
  const checkedBefore = await h.prisma.wikiEntry.count({ where: { ownerId: h.ownerId, spaceId: stopped.spaceId, anchorState: 'verified' } });
  assert.equal(checkedBefore, WIKI_ANCHOR_RULES.listEntriesMax, 'the first operation\'s entries were checked before the stop');

  // The next worker takes it over: the first operation's entries stand checked at this commit and are left alone; the
  // rest are checked.
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, stopped.jobId)).state), { checkAnchor: checkAnchorAgainstRepo });
  assert.equal((await jobOf(h, stopped.jobId)).state, 'succeeded');
  assert.equal(await h.prisma.wikiEntry.count({ where: { ownerId: h.ownerId, spaceId: stopped.spaceId, anchorState: 'verified' } }), count);
  const report = (await runRow(h, stopped.runId)).report as Record<string, unknown>;
  assert.deepEqual(runTotals(report), runTotals(whole), 'the stopped run reports what the straight one does');
  assert.deepEqual(report.anchors, { entries: count, changed: 0, missing: 0, skipped: 0 }, 'every entry checked once, none of the first operation\'s skipped');
});

// ── What ended runs left waiting (2026-10-11, `maintenance.job.server.verify`, `reviewModes.verification.adoption`) ──

/** Every verdict asked answered in prose — no verdict, on either pass — and the case files as `extract` reads them. */
function noVerdicts(extract: (hit: Hit) => string): (hit: Hit) => string {
  return (hit) => (hit.prompt.includes('==== CASE FILE ====') ? extract(hit) : 'The records bear every part of it out.');
}

/** A job's ops, in the order they were recorded: the ops of its changesets, by id. */
async function opsOfJob(h: Harness, jobId: string): Promise<string[]> {
  return (await h.sql.query<{ id: string }>(
    `SELECT o."id" FROM "wiki_changeset_op" o JOIN "wiki_changeset" c ON c."id" = o."changeset_id" WHERE c."job_id" = $1 ORDER BY o."id"`, [jobId],
  )).rows.map((row) => row.id);
}

/** The ops still waiting for their verdict in a space, in the order they were recorded. */
async function waitingIn(h: Harness, spaceId: string): Promise<string[]> {
  return (await h.sql.query<{ id: string }>(
    `SELECT o."id" FROM "wiki_changeset_op" o JOIN "wiki_changeset" c ON c."id" = o."changeset_id"
      WHERE c."space_id" = $1 AND o."decision" = 'verifying' ORDER BY o."id"`, [spaceId],
  )).rows.map((row) => row.id);
}

/** The ops a job asked the model about in its verification: its `verify` requests' units. */
async function verifyUnits(h: Harness, jobId: string): Promise<string[]> {
  return (await h.sql.query<{ unit: string }>(
    `SELECT "unit" FROM "wiki_model_request" WHERE "job_id" = $1 AND "step" = 'verify'`, [jobId],
  )).rows.map((row) => row.unit).sort();
}

/** One op's effective decision (treating an Automatic background spot check as applied) and verdict. */
async function verdictOf(h: Harness, opId: string): Promise<[string, string | null]> {
  const op = await h.prisma.wikiChangesetOp.findUniqueOrThrow({ where: { id: opId }, select: { decision: true, spotCheck: true, verificationVerdict: true } });
  const decision = op.decision === 'pending' && op.spotCheck ? 'auto_applied' : op.decision;
  return [decision, op.verificationVerdict];
}

/** The run of a maintain job of the fixture's space, ended as `state` says, under which its ops are proposed. */
async function endedRun(h: Harness, fx: Fixture, state: 'succeeded' | 'failed' | 'cancelled'): Promise<string> {
  const id = randomUUID();
  await h.prisma.wikiJob.create({
    data: {
      id, ownerId: h.ownerId, spaceId: fx.spaceId, kind: 'maintain', input: {}, state, endedAt: new Date(),
      ...(state === 'failed' ? { error: 'the run failed', failureKind: 'content' } : {}),
    },
  });
  return id;
}

/** A maintain job of the fixture's space that has not ended, and is not claimed while a case runs. */
async function unfinishedRun(h: Harness, fx: Fixture, state: 'queued' | 'waiting'): Promise<string> {
  const id = randomUUID();
  await h.prisma.wikiJob.create({
    data: {
      id, ownerId: h.ownerId, spaceId: fx.spaceId, kind: 'maintain', input: {}, state,
      // Put back for a retry an hour away, or parked on a repository operation.
      ...(state === 'queued' ? { attempts: 1, nextAttemptAt: new Date(Date.now() + 3_600_000) } : { waitingFor: 'repo' }),
    },
  });
  return id;
}

/** Set a job's state, with what the table's CHECKs ask of it: a lease while running, what it waits for while waiting. */
async function jobInState(h: Harness, jobId: string, state: 'queued' | 'running' | 'waiting' | 'succeeded'): Promise<void> {
  await h.sql.query(
    `UPDATE "wiki_job"
        SET "state" = $2::text,
            "lease_owner" = CASE WHEN $2::text = 'running' THEN gen_random_uuid() END,
            "lease_generation" = CASE WHEN $2::text = 'running' THEN gen_random_uuid() END,
            "lease_deadline_at" = CASE WHEN $2::text = 'running' THEN now() + interval '1 minute' END,
            "waiting_for" = CASE WHEN $2::text = 'waiting' THEN 'repo' END,
            "ended_at" = CASE WHEN $2::text = 'succeeded' THEN now() END
      WHERE "id" = $1::uuid`,
    [jobId, state],
  );
}

/** The fixture's session, which has ended (SUCCEEDED), as the principal of an agent's proposal in its space. */
function sessionOf(h: Harness, fx: Fixture): WikiPrincipal {
  return { origin: 'agent', ownerId: h.ownerId, userId: null, sessionId: fx.sessionId };
}

/** Concepts of these titles proposed into the fixture's space by `principal`, each citing the fixture's tool call: their op ids. */
async function proposedAs(h: Harness, principal: WikiPrincipal, fx: Fixture, titles: readonly string[]): Promise<string[]> {
  const answer = await h.service.submitChangeset(principal, fx.spaceId, {
    ops: titles.map((title) => ({
      op: 'add',
      entry: { kind: 'concept', title, summary: `${title}.`, fields: { definition: title, boundaries: title } },
      sources: [{ kind: 'tool_call', ref: fx.callId }],
    })),
    rationale: 'what the spec proposes',
    idempotencyKey: randomUUID(),
  });
  const ops = (answer.ops ?? []) as Array<{ status: string; opId: string }>;
  assert.deepEqual(ops.map((op) => op.status), titles.map(() => 'pending'), `each waits for its verdict: ${JSON.stringify(answer)}`);
  return ops.map((op) => toUuid(op.opId));
}

/** `count` titles of one proposer's own. */
function titlesOf(who: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => `${who} found fact ${i + 1}`);
}

test('the ops an ended run\'s two passes left without a verdict are the next run\'s to adopt: the space\'s next run verifies them, and its report counts them adopted', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  h.maintenance.dossierPage = readerAt(h, [fx]);
  // The first run gets no verdict for any of its three ops on either pass — production's runs 3b2bd5f2 and 61e91611 of
  // 2026-10-10 — and ends succeeded, its ops waiting, its log naming the next run as the one that adopts them.
  h.model.answer = noVerdicts(extractor(fx, 2));
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state));
  assert.equal((await jobOf(h, fx.jobId)).state, 'succeeded', (await jobOf(h, fx.jobId)).error ?? '');
  const waiting = await opsOfJob(h, fx.jobId);
  assert.equal(waiting.length, 3);
  assert.deepEqual(await ownVerdicts(h, fx.jobId), { verdicts: 0, waiting: 3 });
  assert.ok(runLog.includes('3 op(s) of the run\'s own got no verdict: not live, and the next run adopts them'), runLog.join('\n'));
  assert.deepEqual(((await runRow(h, fx.runId)).report as Record<string, unknown>).verification,
    { verified: 0, failed: 3, waitingForNextRun: 3, adopted: { ops: 0, verified: 0, failed: 0 } });

  // The space's next run, with nothing new to read and a model that gives its verdicts: it adopts them.
  runLog.length = 0;
  h.model.answer = extractor(fx, 2);
  const next = await runAgain(h, fx);
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, next.jobId)).state));
  assert.equal((await jobOf(h, next.jobId)).state, 'succeeded', (await jobOf(h, next.jobId)).error ?? '');
  assert.deepEqual(await ownVerdicts(h, fx.jobId), { verdicts: 3, waiting: 0 }, 'every op the ended run left waiting has its verdict');
  const report = (await runRow(h, next.runId)).report as Record<string, unknown>;
  assert.deepEqual(report.verification, { verified: 0, failed: 0, waitingForNextRun: 0, adopted: { ops: 3, verified: 3, failed: 0 } },
    'the report counts them adopted, as an ended session\'s would be');
  // Asked by the run that adopted them, each once under its own id, and applied as the run's own verdicts apply: live, as Auto.
  assert.deepEqual(await verifyUnits(h, next.jobId), [...waiting].sort());
  for (const op of waiting) assert.deepEqual(await verdictOf(h, op), ['auto_applied', 'supported']);
  const lineages = await h.prisma.wikiChangesetOp.findMany({ where: { id: { in: waiting } }, select: { resultEntryId: true } });
  const entries = await h.prisma.wikiEntry.findMany({ where: { id: { in: lineages.map((op) => op.resultEntryId!) } }, select: { status: true, trust: true } });
  assert.deepEqual(entries.map((entry) => [entry.status, entry.trust]), [['active', 'auto'], ['active', 'auto'], ['active', 'auto']]);
  assert.ok(runLog.includes('adopted 3 op(s) ended sessions and runs left waiting for their verification: 3 verified, 0 without a verdict, '
    + 'which wait for the next run'), runLog.join('\n'));
});

test('an ended session\'s op the server\'s run adopts gets its verdict: reported as adopted, it is not refused as none of the job\'s own', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  noDossiers(h, fx);
  // The fixture's session proposed into the space and ended (SUCCEEDED) without verifying its op.
  const [op] = await proposedAs(h, sessionOf(h, fx), fx, ['what the ended session found']);
  h.model.answer = extractor(fx, 0);
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state));
  assert.equal((await jobOf(h, fx.jobId)).state, 'succeeded', (await jobOf(h, fx.jobId)).error ?? '');
  // The verdict the run asked for was recorded: the writer found the op among what the run adopts, where it once
  // answered 404 — no such op of the job's own — and the op kept waiting.
  assert.deepEqual(runLog.filter((line) => line.includes('the server refused the verdict')), []);
  assert.deepEqual(await verdictOf(h, op), ['auto_applied', 'supported']);
  assert.deepEqual(((await runRow(h, fx.runId)).report as { verification: Record<string, unknown> }).verification.adopted, { ops: 1, verified: 1, failed: 0 });
  assert.deepEqual(await verifyUnits(h, fx.jobId), [op]);
});

test('the run adopts from one list, oldest first, whoever proposed each op — ended sessions and ended runs, succeeded, failed or cancelled — and no more than adoptOpsMax a run', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  noDossiers(h, fx);
  // In the order they were recorded: a succeeded run's ops, an ended session's op, a failed run's, a cancelled run's —
  // two more than a run adopts, so the newest two are left over: the failed run's last and the cancelled run's.
  const max = WIKI_MAINTENANCE_JOB.adoptOpsMax;
  const succeeded = await proposedAs(h, wikiMaintainJobPrincipal(h.ownerId, await endedRun(h, fx, 'succeeded')), fx, titlesOf('the succeeded run', 25));
  await delay(5);
  const session = await proposedAs(h, sessionOf(h, fx), fx, ['what the ended session found']);
  await delay(5);
  const failed = await proposedAs(h, wikiMaintainJobPrincipal(h.ownerId, await endedRun(h, fx, 'failed')), fx, titlesOf('the failed run', max - 25));
  await delay(5);
  const cancelled = await proposedAs(h, wikiMaintainJobPrincipal(h.ownerId, await endedRun(h, fx, 'cancelled')), fx, titlesOf('the cancelled run', 1));
  const all = await waitingIn(h, fx.spaceId);
  const sorted = (ids: readonly string[]): string[] => [...ids].sort();
  assert.deepEqual(all, [...sorted(succeeded), ...session, ...sorted(failed), ...cancelled], 'recorded proposer by proposer');
  assert.equal(all.length, max + 2);

  // What the run reads is one list of them all, oldest first.
  const read: string[] = [];
  let after: string | null = null;
  do {
    const page = await h.service.listVerifications(wikiVerifyPrincipal(h.ownerId, null, fx.jobId), fx.spaceId, { adopt: true, after, limit: 20 });
    read.push(...page.items.map((item) => toUuid(item.opId)));
    after = page.next;
  } while (after !== null);
  assert.deepEqual(read, all, 'one list, in the order the ops were recorded');

  // The run adopts the oldest adoptOpsMax of them: the ended session's among them, the newest left for the next run.
  h.model.answer = extractor(fx, 0);
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state));
  assert.equal((await jobOf(h, fx.jobId)).state, 'succeeded', (await jobOf(h, fx.jobId)).error ?? '');
  assert.deepEqual(((await runRow(h, fx.runId)).report as { verification: Record<string, unknown> }).verification.adopted, { ops: max, verified: max, failed: 0 });
  assert.deepEqual(await verifyUnits(h, fx.jobId), sorted(all.slice(0, max)), 'the oldest adoptOpsMax, each asked once');
  assert.deepEqual(await waitingIn(h, fx.spaceId), all.slice(max), 'the newest wait for the next run');
  assert.deepEqual(all.slice(max), [sorted(failed)[failed.length - 1]!, cancelled[0]!]);
  assert.deepEqual(await verdictOf(h, session[0]!), ['auto_applied', 'supported']);

  // The next run takes up what is left.
  const next = await runAgain(h, fx);
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, next.jobId)).state));
  assert.equal((await jobOf(h, next.jobId)).state, 'succeeded', (await jobOf(h, next.jobId)).error ?? '');
  assert.deepEqual(((await runRow(h, next.runId)).report as { verification: Record<string, unknown> }).verification.adopted, { ops: 2, verified: 2, failed: 0 });
  assert.deepEqual(await verifyUnits(h, next.jobId), sorted(all.slice(max)));
  assert.deepEqual(await waitingIn(h, fx.spaceId), []);
});

test('the ops of another space\'s ended run, and of a run of the space that has not ended, are not adopted: the run never asks about them', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  noDossiers(h, fx);
  // Another space of the owner's, whose own run has ended without anything to verify.
  const other = await fixture(h);
  await jobInState(h, other.jobId, 'succeeded');
  // The space: an ended run's op, which the run adopts; and the ops of runs that have not ended — one put back for a
  // retry an hour away, one parked on a repository operation — which are still theirs to verify.
  const [adoptable] = await proposedAs(h, wikiMaintainJobPrincipal(h.ownerId, await endedRun(h, fx, 'succeeded')), fx, ['what an ended run found']);
  const [retrying] = await proposedAs(h, wikiMaintainJobPrincipal(h.ownerId, await unfinishedRun(h, fx, 'queued')), fx, ['what a run put back found']);
  const [parked] = await proposedAs(h, wikiMaintainJobPrincipal(h.ownerId, await unfinishedRun(h, fx, 'waiting')), fx, ['what a parked run found']);
  // The other space: its ended run's op.
  const [elsewhere] = await proposedAs(h, wikiMaintainJobPrincipal(h.ownerId, await endedRun(h, other, 'succeeded')), other, ['what another space\'s run found']);

  h.model.answer = extractor(fx, 0);
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state));
  assert.equal((await jobOf(h, fx.jobId)).state, 'succeeded', (await jobOf(h, fx.jobId)).error ?? '');
  assert.deepEqual(((await runRow(h, fx.runId)).report as { verification: Record<string, unknown> }).verification.adopted, { ops: 1, verified: 1, failed: 0 });
  assert.deepEqual(await verifyUnits(h, fx.jobId), [adoptable]);
  assert.deepEqual(await verdictOf(h, adoptable), ['auto_applied', 'supported']);
  for (const op of [retrying, parked, elsewhere]) {
    assert.deepEqual(await verdictOf(h, op), ['verifying', null]);
    const asked = await h.sql.query(`SELECT 1 FROM "wiki_model_request" WHERE "owner_id" = $1 AND "unit" LIKE $2`, [h.ownerId, `${op}%`]);
    assert.equal(asked.rowCount, 0, `nobody asked about ${op}`);
  }
});

test('an adopted verdict for an ended run\'s op is recorded for the space\'s maintenance run alone: a session, the run that proposed it, another space\'s run, a job of another kind, and the space\'s run while the proposer has not ended are each refused 404', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  const other = await fixture(h);
  const proposer = await endedRun(h, fx, 'succeeded');
  const [op] = await proposedAs(h, wikiMaintainJobPrincipal(h.ownerId, proposer), fx, ['what the ended run found']);
  const articles = randomUUID();
  await h.prisma.wikiJob.create({ data: { id: articles, ownerId: h.ownerId, spaceId: fx.spaceId, kind: 'articles', input: {}, state: 'queued' } });
  const verdict = { opId: op, verdict: 'supported', reason: 'the record says this', model: MODEL };
  const refused = async (principal: WikiPrincipal, who: string, options: { adopt?: boolean } = { adopt: true }): Promise<void> => {
    const answer = await h.service.recordVerifications(principal, fx.spaceId, [verdict], options);
    assert.deepEqual(answer.outcomes.map((outcome) => [outcome.status, (outcome as { httpStatus?: number }).httpStatus]), [['refused', 404]],
      `${who}: ${JSON.stringify(answer.outcomes)}`);
    const listed = await h.service.listVerifications(principal, fx.spaceId, { ...options, limit: 50 });
    assert.ok(!listed.items.some((item) => toUuid(item.opId) === op), `${who} is not handed it`);
  };
  const runOf = (jobId: string): WikiPrincipal => wikiVerifyPrincipal(h.ownerId, null, jobId);

  // A session — what the runner door's maintenance run reports as — finds no job's op at all.
  await refused({ origin: 'maintenance', ownerId: h.ownerId, userId: null, sessionId: fx.sessionId }, 'a session');
  // The run that proposed it: its ops are its own to verify, never its to adopt.
  await refused(runOf(proposer), 'the run that proposed it');
  // Another space's maintenance run, and a job of the space that is not its maintenance run.
  await refused(runOf(other.jobId), 'another space\'s run');
  await refused(runOf(articles), 'a job of another kind');
  // The space's maintenance run reporting it as its own, not as adopted.
  await refused(runOf(fx.jobId), 'the space\'s run, as its own op', {});
  // The space's maintenance run while the run that proposed it has not ended.
  for (const state of ['queued', 'running', 'waiting'] as const) {
    await jobInState(h, proposer, state);
    await refused(runOf(fx.jobId), `the space's run while the proposer is ${state}`);
  }
  await jobInState(h, proposer, 'succeeded');
  assert.deepEqual(await verdictOf(h, op), ['verifying', null], 'nothing of that recorded anything');

  // The space's maintenance run, once the run that proposed it has ended: handed it, and its verdict recorded and applied.
  const listed = await h.service.listVerifications(runOf(fx.jobId), fx.spaceId, { adopt: true, limit: 50 });
  assert.deepEqual(listed.items.map((item) => toUuid(item.opId)), [op]);
  const answer = await h.service.recordVerifications(runOf(fx.jobId), fx.spaceId, [verdict], { adopt: true });
  assert.deepEqual(answer.outcomes.map((outcome) => outcome.status), ['applied'], JSON.stringify(answer.outcomes));
  assert.deepEqual(await verdictOf(h, op), ['auto_applied', 'supported']);
});

// ── A run's pages: one dossier a session ──────────────────────────────────────────────────────────

/** The minute a session of the crossing fixture came to rest at: 2026-09-19T10:<minute>:00Z. */
function restedAt(minute: number, seconds = 0): Date {
  return new Date(Date.UTC(2026, 8, 19, 10, minute, seconds));
}

/** A merge the session recorded at `at`: a fact of its own, and a line in its dossier. */
function mergedReceipt(h: Harness, sessionId: string, at: Date): Prisma.SessionMergeReceiptUncheckedCreateInput {
  return {
    ownerId: h.ownerId, sessionId, result: 'MERGED', sourceBranch: 'orbit/task-spec', sourceSha: 'd'.repeat(40),
    targetBranch: 'main', targetShaBefore: 'e'.repeat(40), targetShaAfter: 'f'.repeat(40), recordedBy: 'AGENT',
    idempotencyKey: `spec-${randomUUID()}`, createdAt: at,
  };
}

/**
 * `count` sessions of the space, come to rest a minute apart — five to a page — and two of them carrying a
 * fact of their own past the last of those: the first's work lands after the tenth minute and the second's
 * question is answered after the fourteenth, so each is past the page its session was read on and the page
 * after hands it out again. Their ids, oldest first.
 */
async function crossingSessions(h: Harness, fx: Fixture, count: number): Promise<string[]> {
  await h.prisma.wikiSpaceWorkspace.create({ data: { spaceId: fx.spaceId, ownerId: h.ownerId, workspaceId: fx.workspaceId } });
  const ids: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    const id = randomUUID();
    await h.prisma.session.create({
      data: {
        id, title: `spec page session ${String(i).padStart(2, '0')}`, prompt: 'p', ownerId: h.ownerId, creatorId: h.ownerId,
        dispatchOrigin: 'USER', turnState: null, finishedAt: new Date(), lastTurnAt: restedAt(i), workspaceId: fx.workspaceId,
      },
    });
    ids.push(id);
  }
  await h.prisma.sessionMergeReceipt.create({ data: mergedReceipt(h, ids[0]!, restedAt(10, 30)) });
  await h.prisma.approval.create({
    data: {
      sessionId: ids[1]!, toolName: 'AskUserQuestion', input: { questions: [{ question: 'which port' }] },
      answers: { 'which port': ['the fixture\'s own'] }, status: 'ALLOWED', createdAt: restedAt(14, 30), decidedAt: restedAt(14, 30),
    },
  });
  return ids;
}

/** One owner-only entry a dossier: counted by the checks, never proposed — a run of these writes no op. */
function onePrinciple(hit: Hit): string {
  if (!hit.prompt.includes('==== CASE FILE ====')) return '{"verdict":"supported","reason":"none of this run\'s own"}';
  return JSON.stringify([{ kind: 'principle', title: 'spec principle', summary: 'a principle only the owner may write' }]);
}

/**
 * The reader the run was handed, recording the sessions each page carried. It is the server's own, taken off
 * the class rather than off the service: the harness's service is one instance for the whole file, and the
 * cases before these leave a page of their own fixture in its place.
 */
function recordingReader(h: Harness, onPage?: (page: number) => Promise<void>): { pages: string[][]; reader: WikiMaintenance['dossierPage'] } {
  const pages: string[][] = [];
  const real = WikiMaintenance.prototype.dossierPage.bind(h.maintenance);
  const reader = (async (ownerId: string, spaceId: string, options?: Parameters<WikiMaintenance['dossierPage']>[2]) => {
    const page = await real(ownerId, spaceId, options);
    pages.push(page.dossiers.map((one) => one.sessionId));
    if (onPage) await onPage(pages.length);
    return page;
  }) as unknown as WikiMaintenance['dossierPage'];
  return { pages, reader };
}

/** What one ended run of the crossing fixture reports, as the numbers the fix is about. */
async function crossingReport(h: Harness, fx: Fixture): Promise<{ state: string; sessions: number; dossiers: number; extracted: number; principles: number; calls: number }> {
  const job = await jobOf(h, fx.jobId);
  const report = (await runRow(h, fx.runId)).report as { sessions: number; dossiers: number; entries: Record<string, number>; tokens: Record<string, number> };
  return {
    state: job.state, sessions: report.sessions, dossiers: report.dossiers,
    extracted: report.entries.extracted, principles: report.entries.principles, calls: report.tokens.calls,
  };
}

test('a session whose facts cross a page is read again on the next page and extracted once: the report counts a distinct dossier, not a page (P10 round 93)', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  const ids = await crossingSessions(h, fx, 14);
  h.model.answer = onePrinciple;
  const { pages, reader } = recordingReader(h);
  h.maintenance.dossierPage = reader;

  const which = worker(h);
  await pass(h, which, async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state));

  const cursor = await h.prisma.wikiCursor.findFirstOrThrow({ where: { spaceId: fx.spaceId, source: 'facts' } });
  assert.deepEqual(
    {
      ...(await crossingReport(h, fx)),
      pages: pages.map((page) => page.length), handedOut: pages.flat().length,
      cursor: cursor.positionAt?.toISOString() ?? null,
    },
    {
      // 5 + 5 + 5 + 1 sessions handed out over four pages, 16 of them and 14 distinct.
      state: 'succeeded', pages: [5, 5, 5, 1], handedOut: 16,
      sessions: 14, dossiers: 14, extracted: 14, principles: 14, calls: 14,
      // The window is the reader's, not the loop's: the cursor stops at the last fact of it either way.
      cursor: restedAt(14, 30).toISOString(),
    },
  );
  // The duplication itself: the first session's work landed after the tenth minute and the second's
  // question was answered after the fourteenth, so each sits on a page of its own after the one it opened.
  assert.equal(pages.flat().filter((one) => one === ids[0]).length, 2, 'the first session was handed out on two pages');
  assert.equal(pages.flat().filter((one) => one === ids[1]).length, 2, 'so was the second');
  assert.deepEqual([pages[0]!.indexOf(ids[0]!), pages[2]!.indexOf(ids[0]!)], [0, 0]);
  // One ask a session, each under its own id: 14 requests, no `<id>#retry` among them.
  const asked = await h.sql.query<{ unit: string }>(
    `SELECT "unit" FROM "wiki_model_request" WHERE "job_id" = $1::uuid AND "step" = 'extract' ORDER BY "unit"`, [fx.jobId],
  ).then((result) => result.rows.map((row) => row.unit));
  assert.deepEqual([asked.length, asked.filter((unit) => unit.endsWith('#retry')).length], [14, 0]);
  assert.deepEqual([...asked].sort(), [...ids].sort(), 'every session of the window, each once');
});

test('a record that arrives between two page reads is extracted with its session, and the run neither fails nor reads it twice', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  const ids = await crossingSessions(h, fx, 14);
  h.model.answer = onePrinciple;
  // Between the first page and the second: the owner writes to the first session — the one the pages hand
  // out twice — and its work lands. Its dossier changes under the run, and its merge is a fact of its own
  // past the window, which the next run reads.
  const { reader } = recordingReader(h, async (page) => {
    if (page !== 1) return;
    await h.prisma.conversationTurn.create({
      data: {
        sessionId: ids[0]!, seq: 1, clientTurnId: `spec-${randomUUID()}`, sendIntent: 'NEXT_TURN', kind: 'message',
        content: 'the fixture takes its port from the runner now', createdAt: restedAt(15),
      },
    });
    await h.prisma.sessionMergeReceipt.create({ data: { ...mergedReceipt(h, ids[0]!, new Date()), sourceSha: '9'.repeat(40) } });
  });
  h.maintenance.dossierPage = reader;

  const which = worker(h);
  await pass(h, which, async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state));

  assert.deepEqual(
    { ...(await crossingReport(h, fx)), refused: runLog.filter((line) => line.includes('already exists with a different call')).length },
    { state: 'succeeded', sessions: 14, dossiers: 14, extracted: 14, principles: 14, calls: 14, refused: 0 },
  );
  // The one ask for that session carries the newest read of it: the owner's words are in the case file.
  const asked = h.model.hits.filter((hit) => hit.prompt.includes('SESSION: spec page session 01\n'));
  assert.equal(asked.length, 1, 'the session was asked about once');
  const body = asked[0]!.prompt.slice(asked[0]!.prompt.indexOf('SESSION:'));
  assert.ok(body.includes('the fixture takes its port from the runner now'), body.slice(0, 900));
  // The fact it recorded mid-run is past the window: the cursor stops at the window's end, not at it.
  const cursor = await h.prisma.wikiCursor.findFirstOrThrow({ where: { spaceId: fx.spaceId, source: 'facts' } });
  assert.equal(cursor.positionAt?.toISOString(), restedAt(14, 30).toISOString());
  assert.equal(await h.prisma.sessionMergeReceipt.count({ where: { sessionId: ids[0]!, createdAt: { gt: cursor.positionAt! } } }), 1,
    'what the session recorded mid-run is still ahead of the cursor, for the next run');
});

// ── An answer that falls into a repetition loop (2026-12-18) ─────────────────────────────────────

/** The session a case file is of, by its title's number (`crossingSessions`). */
const sessionNumber = (hit: Hit): number => Number(/SESSION: spec page session (\d+)\n/u.exec(hit.prompt)?.[1] ?? -1);

test('one session whose answer falls into a repetition loop yields nothing and is named, and the run goes on with the rest', { skip, timeout: 120_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  const ids = await crossingSessions(h, fx, 14);
  h.model.answer = (hit) => (sessionNumber(hit) === 3 ? STUCK : onePrinciple(hit));
  h.maintenance.dossierPage = recordingReader(h).reader;
  await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state));

  assert.deepEqual(await crossingReport(h, fx), { state: 'succeeded', sessions: 14, dossiers: 14, extracted: 13, principles: 13, calls: 14 });
  assert.deepEqual(((await runRow(h, fx.runId)).report as { looped?: string[] }).looped, [ids[2]], 'the session nothing was taken from is named');
  assert.ok(runLog.some((line) => line.includes(ids[2]!) && line.includes('repetition loop')), 'and logged');
  const { rows } = await h.sql.query<{ unit: string; state: string; error_kind: string; attempts: number }>(
    `SELECT "unit", "state", "error_kind", "attempts" FROM "wiki_model_request" WHERE "job_id" = $1 AND "state" <> 'succeeded'`, [fx.jobId]);
  assert.deepEqual(rows, [{ unit: ids[2], state: 'failed', error_kind: 'other', attempts: 0 }], 'asked once, and not again');
  const cursor = await h.prisma.wikiCursor.findFirstOrThrow({ where: { spaceId: fx.spaceId, source: 'facts' } });
  assert.equal(cursor.positionAt?.toISOString(), restedAt(14, 30).toISOString(), 'the cursor moved');
});

test('three sessions whose answers fall into a loop stop the run as content before anything is recorded, and the next run reads every session again', { skip, timeout: 120_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h);
  const ids = await crossingSessions(h, fx, 14);
  h.model.answer = (hit) => ([3, 7, 12].includes(sessionNumber(hit)) ? STUCK : onePrinciple(hit));
  h.maintenance.dossierPage = recordingReader(h).reader;
  const positionOf = async () => (await h.prisma.wikiCursor.findFirst({ where: { spaceId: fx.spaceId, source: 'facts' } }))?.positionAt?.toISOString() ?? null;
  const before = await positionOf();
  const which = worker(h);
  await pass(h, which, async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state));
  const job = await jobOf(h, fx.jobId);
  assert.deepEqual([job.state, job.failure_kind], ['failed', 'content'], 'not retried: the next run is the retry');
  assert.match(job.error ?? '', /^extract: the answers for 3 of 14 session\(s\) fell into a repetition loop/u);
  const report = (await runRow(h, fx.runId)).report as { looped: string[]; stoppedAt: string; cursorAdvanced?: boolean; ops: { recorded: number } };
  assert.deepEqual([...report.looped].sort(), [ids[2], ids[6], ids[11]].sort());
  assert.deepEqual([report.stoppedAt, report.cursorAdvanced, report.ops.recorded], ['extract', undefined, 0]);
  assert.equal(await positionOf(), before, 'the cursor did not move');

  // The model server is well again: the next run takes every session of the window in, the three among them.
  h.model.answer = onePrinciple;
  const next = await runAgain(h, fx);
  await pass(h, which, async () => ['succeeded', 'failed'].includes((await jobOf(h, next.jobId)).state));
  const again = await crossingReport(h, { ...fx, ...next });
  assert.deepEqual([again.state, again.dossiers, again.extracted], ['succeeded', 14, 14]);
});

// ── A replay after the lease ran out (2026-11-06) ────────────────────────────────────────────────

/**
 * The first advance of a run held, as a worker on a stalled host holds its job: every question asked and answered, the ops
 * recorded, the cursor not moved. `release` lets the held attempt go as the platform's failure; by then another worker holds the
 * job, and what the attempt settles is nothing. The advances after the first are the server's own.
 */
function holdFirstAdvance(h: Harness): { held: () => boolean; release: () => void; restore: () => void } {
  let holding = false;
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.maintenance.advanceRecorded = (async (...args: Parameters<WikiMaintenance['advanceRecorded']>) => {
    if (holding) return WikiMaintenance.prototype.advanceRecorded.apply(h.maintenance, args);
    holding = true;
    await released;
    throw new WikiJobInfraError('the stalled attempt was let go after its job was taken over');
  }) as WikiMaintenance['advanceRecorded'];
  return {
    held: () => holding,
    release: () => release(),
    restore: () => {
      h.maintenance.advanceRecorded = WikiMaintenance.prototype.advanceRecorded;
    },
  };
}

/** The job's lease runs out, as it does when its worker stops renewing: the next pass's sweep puts it back and claims it. */
async function leaseRunsOut(h: Harness, jobId: string): Promise<void> {
  const { rowCount } = await h.sql.query(
    `UPDATE "wiki_job" SET "lease_deadline_at" = now() - interval '1 second' WHERE "id" = $1 AND "state" = 'running'`, [jobId],
  );
  assert.equal(rowCount, 1, 'the job is running under the stalled attempt');
}

/** A job's questions of the extraction and of the notes pass: each row, by step, unit and attempt. */
async function questionsOf(h: Harness, jobId: string): Promise<string[]> {
  return (await h.sql.query<{ row: string }>(
    `SELECT "step" || ' ' || "unit" || ' ' || "attempt" AS "row" FROM "wiki_model_request"
      WHERE "job_id" = $1 AND "step" IN ('extract', 'claims') ORDER BY 1`, [jobId],
  )).rows.map((one) => one.row);
}

/** The space's ops and the changesets that hold them. */
async function writtenOps(h: Harness, fx: Fixture): Promise<{ changesets: number; ops: string[] }> {
  const rows = await h.prisma.wikiChangesetOp.findMany({ where: { ownerId: h.ownerId, changeset: { spaceId: fx.spaceId } }, orderBy: { id: 'asc' }, select: { id: true, changesetId: true } });
  return { changesets: new Set(rows.map((row) => row.changesetId)).size, ops: rows.map((row) => row.id) };
}

/** The hash the space's record of a session holds: what `unchanged` compares the session's next read with. */
async function recordedHash(h: Harness, fx: Fixture, sessionId: string): Promise<string> {
  return (await h.sql.query<{ hash: string }>(`SELECT "hash" FROM "wiki_dossier" WHERE "space_id" = $1 AND "session_id" = $2`, [fx.spaceId, sessionId])).rows[0]!.hash;
}

/** The session's case file as a page reads it now, and its notes' file. */
async function readNow(h: Harness, sessionId: string): Promise<{ hash: string; text: string; notes: string }> {
  const reader = h.prisma as unknown as DossierReader;
  const records = (await loadDossierRecords(reader, h.ownerId, sessionId))!;
  const dossier = await buildDossier(reader, records, { literals: [] });
  const notes = await buildDossier(reader, records, { literals: [], claims: true });
  return { hash: dossier.hash, text: dossier.text, notes: notes.text };
}

/** The prompt a job's question of `step` about a session was asked with. */
async function promptAsked(h: Harness, jobId: string, step: string, sessionId: string): Promise<string> {
  return (await h.sql.query<{ prompt: string }>(
    `SELECT "request"->>'prompt' AS "prompt" FROM "wiki_model_request" WHERE "job_id" = $1 AND "step" = $2 AND "unit" = $3`, [jobId, step, sessionId],
  )).rows[0]!.prompt;
}

/**
 * The first attempt of the fixture's run, held at its advance with its ops recorded; then `between` — what the sessions do
 * while it stalls — and the lease running out; then the replay, by the next worker, to its end. Answers what the first
 * attempt left, for the case to hold the replay to. The first worker's lease is an hour long and never renewed: it runs out
 * when the case says so and not before, however slowly a loaded host gets the attempt to its advance — where a 60-second
 * lease could run out first, and that worker's own next pass take the job over while the attempt still runs.
 */
async function replayedAfterLostLease(h: Harness, fx: Fixture, between: () => Promise<void>): Promise<{ questions: string[]; written: { changesets: number; ops: string[] }; hits: number }> {
  const hold = holdFirstAdvance(h);
  try {
    await pass(h, worker(h, { leaseMs: 3_600_000, renewMs: 3_600_000 }), async () => hold.held());
    const questions = await questionsOf(h, fx.jobId);
    const written = await writtenOps(h, fx);
    const hits = h.model.hits.length;
    await between();
    await leaseRunsOut(h, fx.jobId);
    await pass(h, worker(h), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state));
    return { questions, written, hits };
  } finally {
    hold.release();
    hold.restore();
  }
}

/** The questions of the extraction and the notes pass among the calls the model was sent since `from`. */
function asksSince(h: Harness, from: number): number {
  return h.model.hits.slice(from).filter((hit) => isExtraction(hit.prompt) || isNotesPass(hit.prompt)).length;
}

test('a run whose lease ran out is replayed, and a session that got records meanwhile is asked what the first attempt asked: the round succeeds, the model is asked nothing again and no op is written twice (2026-11-06)', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await realFixture(h);
  const going = await workedSession(h, fx);
  const still = await workedSession(h, fx);
  h.model.answer = ({ prompt }) => (isExtraction(prompt)
    ? JSON.stringify([entryOf(fx, prompt, `PORT 在导入时读取 ${createHash('sha256').update(prompt).digest('hex').slice(0, 8)}`)])
    : SUPPORTED);
  let read = '';
  let now = { hash: '', text: '', notes: '' };
  const first = await replayedAfterLostLease(h, fx, async () => {
    read = await recordedHash(h, fx, going.id);
    // While the first attempt stalls, one session goes on: the owner writes to it again, and the test is run once more.
    await h.sql.query(
      `INSERT INTO "conversation_turn"("id","session_id","seq","client_turn_id","content","status","kind","send_intent")
       VALUES ($1,$2,2,$3,$4,'ANSWERED','message','NEXT_TURN')`,
      [randomUUID(), going.id, `spec-${randomUUID()}`, '再确认一次：端口一律从 fixture 的返回值里取，任何地方都不要写死。'],
    );
    await recordCall(h, going.id, 'Bash', { command: 'go test ./...' }, 'ok  \texample.com/app\t0.180s');
    now = await readNow(h, going.id);
  });
  // The first attempt asked about both sessions and recorded an op of each; the session the replay read is another.
  assert.deepEqual(first.questions, [`extract ${going.id} 1`, `extract ${still.id} 1`].sort());
  assert.deepEqual([first.written.changesets, first.written.ops.length], [1, 2]);
  assert.notEqual(now.hash, read, 'the session went on: read again, its case file is not the one the first attempt asked about');
  assert.ok(!(await promptAsked(h, fx.jobId, 'extract', going.id)).includes(now.text));

  // The round succeeds, one lost lease counted against the job and two starts on the run.
  const job = await h.sql.query<{ state: string; attempts: number; error: string | null }>(`SELECT "state", "attempts", "error" FROM "wiki_job" WHERE "id" = $1`, [fx.jobId]);
  assert.deepEqual(job.rows[0], { state: 'succeeded', attempts: 1, error: null }, String(job.rows[0]?.error));
  const run = await runRow(h, fx.runId);
  assert.deepEqual([run.outcome, run.attempts], ['succeeded', 2]);
  assert.equal(runLog.filter((line) => line.includes('already exists with a different call')).length, 0);
  // Nothing asked twice: the replay asked the model no question of the extraction, made no request of its own for it, and the
  // run's calls are its requests, each once — the two extractions and the two verdicts.
  assert.equal(asksSince(h, first.hits), 0, 'the replay asked the model nothing the first attempt had asked');
  assert.deepEqual(await questionsOf(h, fx.jobId), first.questions);
  const report = run.report as unknown as { dossiers: number; entries: Record<string, number>; ops: Record<string, number>; tokens: Record<string, number> };
  assert.deepEqual([report.dossiers, report.entries.kept, report.ops.recorded, report.ops.refused, report.tokens.calls], [2, 2, 2, 0, 4]);
  // Nothing written twice: the replay's batch is the first attempt's, and met its own changeset; each op got one verdict.
  assert.deepEqual(await writtenOps(h, fx), first.written);
  assert.deepEqual(await ownVerdicts(h, fx.jobId), { verdicts: 2, waiting: 0 });
  // The space's record says what the extraction read, not the newer read: the next run holds the session to the file asked.
  assert.equal(await recordedHash(h, fx, going.id), read);
});

test('the notes pass is replayed the same way: a session that wrote another note meanwhile has its notes asked as the first attempt asked them, and its entry is neither lost nor written twice (2026-11-06)', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await realFixture(h);
  const noted = await workedSession(h, fx, { notes: [NOTE] });
  h.model.answer = ({ prompt }) => {
    if (isExtraction(prompt)) return JSON.stringify([entryOf(fx, prompt, 'PORT 在导入时读取')]);
    if (isNotesPass(prompt)) return shownAs(fx, prompt, 'The fixture owes the test its url');
    return SUPPORTED;
  };
  let now = { hash: '', text: '', notes: '' };
  const first = await replayedAfterLostLease(h, fx, async () => {
    // While the first attempt stalls, the agent writes a second note to its memory: a claim only the notes pass reads.
    await recordCall(h, noted.id, 'Write', {
      file_path: '/home/me/.claude/projects/app/memory/note-2.md',
      content: '---\ntype: project\n---\nThe fixture reads PORT when it is imported, so setting it afterwards changes nothing.\n',
    }, 'File created.');
    now = await readNow(h, noted.id);
  });
  assert.deepEqual(first.questions, [`claims ${noted.id} 1`, `extract ${noted.id} 1`]);
  assert.deepEqual([first.written.changesets, first.written.ops.length], [2, 2], 'the extraction\'s op and the note\'s, each in a batch of its own');
  // The extraction reads the session as before (a write to memory is no line of it); the notes pass reads another file.
  assert.ok((await promptAsked(h, fx.jobId, 'extract', noted.id)).includes(`\n==== CASE FILE ====\n${now.text}\n==== END OF CASE FILE ====`));
  assert.ok(now.notes.includes('C2 claim: The fixture reads PORT when it is imported'));
  assert.ok(!(await promptAsked(h, fx.jobId, 'claims', noted.id)).includes(now.notes));

  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.equal(runLog.filter((line) => line.includes('already exists with a different call')).length, 0, runLog.join('\n'));
  // The notes the replay reports are the ones the first attempt asked about, answered as it answered them.
  const report = (await runRow(h, fx.runId)).report as unknown as { claims: Record<string, number>; ops: Record<string, number> };
  assert.deepEqual(report.claims, { ...emptyClaims, claudeSessions: 1, seen: 1, shown: 1, entries: 1 });
  assert.deepEqual([report.ops.recorded, report.ops.refused], [2, 0]);
  assert.equal(asksSince(h, first.hits), 0, 'the replay asked the model nothing the first attempt had asked');
  assert.deepEqual(await questionsOf(h, fx.jobId), first.questions);
  assert.deepEqual(await writtenOps(h, fx), first.written);
  assert.deepEqual(await ownVerdicts(h, fx.jobId), { verdicts: 2, waiting: 0 });
  const ops = await h.prisma.wikiChangesetOp.findMany({ where: { ownerId: h.ownerId, changeset: { spaceId: fx.spaceId } }, select: { promptedBy: true } });
  assert.deepEqual(ops.filter((op) => op.promptedBy !== null).map((op) => op.promptedBy), [{ eventId: noted.writes.get('note-1.md'), file: 'note-1.md' }], 'the first note\'s entry, once');
});

/** The second reading's question: the entry, the evidence and where the investigation stood, then its conclusion. */
const secondReading = (hit: Hit): boolean => hit.prompt.includes('\n\n{"conclusion":');
/** The second reading agrees with the conclusion put to it. */
const confirmed = (_hit?: Hit): string => '{"agree": true}';
/** The entry and the evidence an investigation starts from: the first part of each of its prompts. */
const materialOf = (hit: Hit) => JSON.parse(hit.prompt.split('\n\n')[0]!);
/** Where an investigation stands in a prompt: its looks, the owner's answers, its round. */
const stateOf = (hit: Hit) => JSON.parse(hit.prompt.split('\n\n')[1]!) as { looks?: unknown[]; owner?: Array<{ question: string; answer: string }>; round: number };
/** Whether a prompt is one of a challenge's investigation. */
const investigating = (hit: Hit): boolean => hit.prompt.startsWith('{"entry":');
/** A conclusion its evidence bears out, about an entry of `pendingChallenges`. */
const researched = (verdict: string, over: Record<string, unknown> = {}): string => JSON.stringify({
  verdict, reason: 'src/app.go says that main starts the app.', evidence: [{ path: 'src/app.go', quote: '// main starts the app.' }],
  ...(verdict === 'amend' ? { summary: 'The app starts here.' } : {}), ...over,
});
/** A question for the owner, never a bare one: what the agent found, its suggestion first and why. */
const ASKING = JSON.stringify({ ask: {
  question: 'Should the entry go on describing how the app starts, though only one comment says so?', found: 'src/app.go says main starts the app, and nothing else names a start.',
  why: 'The file says so in as many words.', answers: [{ label: 'Yes', description: 'Keep the entry.' }, { label: 'No', description: 'Retire it.' }],
} });

test('automatic challenge research applies one reversible batch, to what the owner wrote or confirmed too, which keeps its trust', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { capabilities: FOLDER_RUNNER, snapshotRow: false });
  await holdFolderSnapshot(h, fx.spaceId, TREE_ONE);
  noDossiers(h, fx);
  const cases: Array<{ verdict: 'retire' | 'amend' | 'keep'; trust: string; ownerRevision?: true; principle?: true; gone?: true }> = [
    { verdict: 'retire', trust: 'auto' }, { verdict: 'amend', trust: 'auto' }, { verdict: 'keep', trust: 'auto' },
    { verdict: 'retire', trust: 'confirmed' }, { verdict: 'amend', trust: 'confirmed' }, { verdict: 'amend', trust: 'unreviewed', ownerRevision: true },
    { verdict: 'keep', trust: 'owner', principle: true }, { verdict: 'keep', trust: 'auto', gone: true },
  ];
  const ids = await anchoredEntries(h, fx.spaceId, 'abcd0488', cases.map(({ gone }) => [
    { type: 'path', path: 'src/app.go' }, ...(gone ? [{ type: 'path', path: 'src/gone.go' }] : []),
  ]));
  const ownerId = h.ownerId;
  const group = await h.prisma.wikiChangeset.create({ data: { ownerId, spaceId: fx.spaceId, origin: 'owner',
    status: 'pending', expiresAt: new Date(Date.now() + 60_000) } });
  for (const [seq, { verdict, trust, ownerRevision, principle }] of cases.entries()) {
    const id = ids[seq]!;
    const entry = await h.prisma.wikiEntry.update({ where: { id }, data: {
      trust, challenged: true, ...(principle ? { kind: 'principle' } : {}), title: `main starts the app ${seq}`,
    } });
    await h.prisma.wikiEntryRevision.create({ data: { ownerId, entryId: id, revision: 1, title: entry.title,
      summary: entry.summary, fields: entry.fields as Prisma.InputJsonObject, topics: [], aliases: [],
      anchors: entry.anchors as Prisma.InputJsonArray, contentSha256: 'a'.repeat(64), authorKind: ownerRevision ? 'owner' : 'system', authorUserId: ownerRevision ? ownerId : null } });
    await h.prisma.wikiChangesetOp.create({ data: { ownerId, changesetId: group.id, seq, entryId: id,
      op: 'challenge', payload: { reason: verdict } } });
  }
  const doc = await h.prisma.wikiDoc.create({ data: { ownerId, spaceId: fx.spaceId, slug: 'triage', planId: randomUUID(),
    planDocId: randomUUID(), planVersion: 1, repoSha: REPO.sha } });
  const section = await h.prisma.wikiDocSection.create({ data: { docId: doc.id, ownerId, key: 'triage',
    planSectionId: randomUUID(), materialSha256: 'a'.repeat(64), blocks: [], repoSha: REPO.sha } });
  const sentence = await h.prisma.wikiDocSentence.create({ data: { ownerId, sectionId: section.id, position: 0,
    block: 0, status: 'sourced', text: 'The app starts here.' } });
  await h.prisma.wikiDocFootnote.create({ data: { ownerId, sentenceId: sentence.id, position: 0, kind: 'code',
    ref: 'src/app.go', sha: REPO.sha, lineStart: 1, lineEnd: 1, verdict: 'verified', quote: 'package main',
    checkedBy: 'runner', viaEntryId: ids[0] } });
  h.model.answer = hit => {
    if (secondReading(hit)) return confirmed(hit);
    const material = materialOf(hit);
    assert.equal(material.evidence.files['src/app.go'], FOLDER_APP);
    return researched(material.reason);
  };
  await pass(h, worker(h, { wake: true }), async () => ['failed', 'succeeded'].includes((await jobOf(h, fx.jobId)).state),
    { snapshotSha: TREE_ONE, filesAt: { [TREE_ONE]: { 'src/app.go': FOLDER_APP } }, checkAnchor: runnerAt(['src/gone.go']) });
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.deepEqual(await diffsAsked(h, fx.jobId), []);
  assert.equal((await h.prisma.wikiDocSentence.findUniqueOrThrow({ where: { id: sentence.id } })).withdrawnReason, 'retired');
  const ops = await h.prisma.wikiChangesetOp.findMany({ where: { changesetId: group.id }, orderBy: { seq: 'asc' } });
  const changed = cases.flatMap(({ verdict, gone }, i) => (verdict !== 'keep' || gone ? [i] : []));
  for (const [i, { verdict, trust, gone }] of cases.entries()) {
    const entry = await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: ids[i] } });
    assert.equal(entry.challenged, false, `${i}: settled`);
    assert.equal(entry.trust, trust, `${i}: with the trust it had`);
    assert.equal(entry.status, verdict === 'retire' ? 'retired' : 'active');
    assert.equal(entry.currentRevision, verdict === 'amend' || gone ? 2 : 1);
    assert.equal(ops[i]!.decision, changed.includes(i) ? 'edited' : 'accepted');
    assert.equal(ops[i]!.answeredBy, 'research');
    assert.equal(ops[i]!.appliedByMode, null);
    assert.equal((ops[i]!.payload as { research: { verdict: string } }).research.verdict, verdict);
  }
  const sets = await h.prisma.wikiChangeset.findMany({ where: { jobId: fx.jobId }, include: { ops: true } });
  assert.equal(sets.length, 1);
  const report = (await runRow(h, fx.runId)).report as unknown as { ops: { recorded: number; applied: number } };
  assert.equal(report.ops.recorded, changed.length);
  assert.equal(report.ops.applied, changed.length);
  assert.equal(sets[0]!.origin, 'maintenance');
  assert.deepEqual(sets[0]!.ops.map(o => o.answersChallenge).sort(), changed.map((i) => ops[i]!.id).sort());
  assert.ok(sets[0]!.ops.every(o => o.appliedByMode === 'automatic'));
  await h.service.revertChangeset(ownerId, ownerId, sets[0]!.id, null);
  for (const i of [0, 1, 3, 4, 5]) {
    const entry = await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: ids[i] } });
    assert.equal(entry.status, 'active');
    assert.equal(entry.summary, 'a live entry');
    if (cases[i]!.trust === 'confirmed') assert.equal(entry.trust, 'confirmed', `${i}: undone, still confirmed`);
  }
});

async function pendingChallenges(h: Harness, fx: Fixture, count: number): Promise<string[]> {
  const ownerId = h.ownerId;
  const ids = await anchoredEntries(h, fx.spaceId, randomUUID().slice(0, 8),
    Array.from({ length: count }, () => [{ type: 'path', path: 'src/app.go' }]));
  const group = await h.prisma.wikiChangeset.create({ data: { ownerId, spaceId: fx.spaceId, origin: 'owner',
    status: 'pending', expiresAt: new Date(Date.now() + 86_400_000) } });
  await h.prisma.wikiChangesetOp.createMany({ data: ids.map((entryId, seq) => ({ ownerId, changesetId: group.id,
    seq, entryId, op: 'challenge', payload: { reason: 'Check the startup claim.' } })) });
  await h.prisma.wikiEntry.updateMany({ where: { ownerId, id: { in: ids } }, data: { challenged: true, title: 'main starts the app' } });
  return ids;
}

test('open challenges reserve half the breaker before adds', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { activeEntries: 95, wholeFile: true });
  await pendingChallenges(h, fx, 5);
  const extract = extractor(fx, 6);
  h.model.answer = hit => investigating(hit)
    ? (secondReading(hit) ? confirmed(hit) : researched('retire')) : extract(hit);
  h.maintenance.dossierPage = (async () => ({ ...(pageOf(fx) as Record<string, unknown>), from: encodeCursorToken(fx.spaceId, null) })) as unknown as WikiMaintenance['dossierPage'];
  await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state),
    { filesAt: { [REPO.sha]: { 'src/app.go': FOLDER_APP } }, checkAnchor: runnerAt([]) });
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  const report = (await runRow(h, fx.runId)).report as unknown as { ops: { heldBackByBreaker: number } };
  assert.equal(report.ops.heldBackByBreaker, 6);
  assert.equal(await h.prisma.wikiEntry.count({ where: { spaceId: fx.spaceId, status: 'retired' } }), 5);
});

for (const mode of ['offline', 'backfill', 'manual', 'tiered'] as const) {
  test(`triage guard keeps open challenges untouched during ${mode} runs`, { skip }, async () => {
    const h = await boot();
    await clearWork(h);
    const fx = mode === 'backfill' ? await backfillFixture(h) : await fixture(h,
      mode === 'offline' ? { workspace: false } : { reviewMode: mode });
    await pendingChallenges(h, fx, 1);
    const run = mode === 'backfill' ? await backfill(h, fx, [{ sessionId: fx.sessionId }]) : fx;
    if (mode !== 'backfill') noDossiers(h, fx);
    await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, run.jobId)).state),
      { checkAnchor: runnerAt([]) });
    const job = await jobOf(h, run.jobId);
    assert.equal(job.state, 'succeeded', job.error ?? '');
    assert.equal((await requestsOf(h, run.jobId)).filter(row => row.step === 'triageChallenges').length, 0);
    const op = await h.prisma.wikiChangesetOp.findFirstOrThrow({ where: { changeset: { spaceId: fx.spaceId }, op: 'challenge' } });
    assert.equal(op.decision, 'pending');
    assert.equal((op.payload as Prisma.JsonObject).research, undefined);
  });
}

/** The challenges a run researched, by what each is filed as: its place among `pendingChallenges`. */
async function takenUp(h: Harness, fx: Fixture, jobId: string): Promise<number[]> {
  const asked = new Set((await requestsOf(h, jobId)).filter((row) => row.step === 'triageChallenges').map((row) => row.unit.split('#')[0]));
  const ops = await h.prisma.wikiChangesetOp.findMany({ where: { op: 'challenge', changeset: { spaceId: fx.spaceId } }, orderBy: { seq: 'asc' } });
  return ops.filter((op) => asked.has(op.id)).map((op) => op.seq);
}

const places = (from: number, to: number): number[] => Array.from({ length: to - from }, (_, i) => from + i);
/** An answer no investigation can take: no JSON object with a look, a question or a verdict in it. */
const UNREADABLE = 'I would say this one is fine.';
/**
 * The prompts an investigation that never gets an answer it can take asks: the first, and each answer not taken asked for
 * again, each of the three once more for only its JSON, as prose is.
 */
const ASKS_UNTIL_FAILED = 6;

test('challenge triage resumes at a newer snapshot within the same cap, breaker and reversible changeset', { skip, timeout: 240_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const max = WIKI_CHALLENGE_TRIAGE.max;
  const fx = await fixture(h, { activeEntries: 100 - max - 2, wholeFile: true, snapshot: { files: {}, commits: [REPO.sha] } });
  noDossiers(h, fx);
  const entries = await pendingChallenges(h, fx, max + 2);
  await h.prisma.wikiEntryRevision.createMany({ data: entries.map((entryId) => ({
    entryId, ownerId: h.ownerId, revision: 1, title: 'main starts the app', summary: 'a live entry',
    fields: { definition: 'x', boundaries: 'y' }, topics: [], aliases: [], anchors: [{ type: 'path', path: 'src/app.go' }],
    contentSha256: 'a'.repeat(64), authorKind: 'system',
  })) });
  const challenges = () => h.prisma.wikiChangesetOp.findMany({
    where: { op: 'challenge', changeset: { spaceId: fx.spaceId } }, orderBy: { seq: 'asc' },
  });
  const requests = async () => (await requestsOf(h, fx.jobId)).filter((row) => row.step === 'triageChallenges');
  const completed = 4;
  let primary = 0;
  h.model.answer = (hit) => secondReading(hit) ? confirmed(hit) : primary === 1 ? ASKING : researched('retire');
  let holding = false;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  h.model.hold = async (hit) => {
    if (!investigating(hit) || secondReading(hit) || ++primary <= completed) return;
    holding = true;
    await held;
  };
  const play = { filesAt: { [REPO.sha]: { 'src/app.go': FOLDER_APP } }, checkAnchor: runnerAt([]) };
  const first = worker(h, { wake: true });
  await pass(h, first, async () => holding, play);
  await first.executor.onModuleDestroy();
  await first.queue.onModuleDestroy();
  release();
  const before = await challenges();
  assert.equal((await jobOf(h, fx.jobId)).state, 'queued');
  assert.deepEqual(before.map((op) => op.decision).slice(0, completed), ['pending', 'edited', 'edited', 'edited']);
  assert.ok(before.slice(0, completed).every((op) => (op.payload as { research?: { ref: string } }).research?.ref === REPO.sha),
    'each finished finding is already stored, including the question waiting for the owner');
  assert.equal((before[0]!.payload as { question?: { text: string } }).question?.text, 'Should the entry go on describing how the app starts, though only one comment says so?');
  assert.equal((before[completed]!.payload as Prisma.JsonObject).research, undefined);
  const previous = new Set((await requests()).map((row) => row.unit));

  h.model.hold = async () => undefined;
  h.model.answer = (hit) => secondReading(hit) ? confirmed(hit) : researched('retire');
  const newer = 'f'.repeat(40);
  await h.sql.query('UPDATE "wiki_repo_snapshot" SET "sha" = $2 WHERE "space_id" = $1', [fx.spaceId, newer]);
  await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), {
    snapshotSha: newer, filesAt: { ...play.filesAt, [newer]: { 'src/app.go': FOLDER_APP + '// New snapshot.\n' } },
    checkAnchor: runnerAt([], [REPO.sha]),
    diffs: { [REPO.sha]: { files: [{ status: 'M', path: 'src/app.go' }], docs: [] } },
  });
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  const after = await challenges();
  assert.deepEqual(after.slice(0, completed).map((op) => op.payload), before.slice(0, completed).map((op) => op.payload),
    'the question waiting for the owner survives the restart as it was');
  const replayed = new Set((await requests()).filter((row) => !previous.has(row.unit)).map((row) => row.unit.split('#')[0]));
  assert.deepEqual(replayed, new Set(after.slice(completed, max).map((op) => op.id)), 'only the remaining selected challenges are asked');
  assert.deepEqual(await takenUp(h, fx, fx.jobId), places(0, max));
  assert.ok(after.slice(completed, max).every((op) => (op.payload as { research?: { ref: string } }).research?.ref === newer));
  assert.ok(after.slice(max).every((op) => (op.payload as Prisma.JsonObject).research === undefined));

  const sets = await h.prisma.wikiChangeset.findMany({ where: { jobId: fx.jobId }, include: { ops: { orderBy: { seq: 'asc' } } } });
  assert.equal(sets.length, 1);
  assert.deepEqual(sets[0]!.ops.map((op) => op.answersChallenge), after.slice(1, 11).map((op) => op.id),
    'the 10% breaker permits ten distinct entries across both attempts, one op each');
  assert.ok(after.slice(11, max).every((op) => (op.payload as { research: { deferred?: boolean } }).research.deferred));
  await h.service.revertChangeset(h.ownerId, h.ownerId, sets[0]!.id, null);
  assert.equal(await h.prisma.wikiEntry.count({ where: { id: { in: entries }, status: 'active', summary: 'a live entry' } }), entries.length);
});

/** The error object vLLM streamed in place of a chunk on 2026-12-17, its message shortened. */
const SERVER_ERROR = { message: 'EngineCore encountered an issue. See stack trace for the root cause.', type: 'InternalServerError', param: null, code: 500 };
/** The entry title that marks the challenge whose investigation meets the server error. */
const FLAKY = 'main starts the app (flaky)';

for (const { name, times } of [
  { name: 'once: the request is retried and the run goes on to its verdict', times: 1 },
  { name: 'every time: the run still succeeds, and that challenge alone keeps the failure', times: Infinity },
] as const) {
  test(`a 500 the model streams mid-answer in a challenge's investigation, ${name}`, { skip, timeout: 120_000 }, async () => {
    const h = await boot();
    await clearWork(h);
    const fx = await fixture(h, { wholeFile: true });
    noDossiers(h, fx);
    const [flaky, steady] = await pendingChallenges(h, fx, 2);
    await h.prisma.wikiEntry.update({ where: { id: flaky }, data: { title: FLAKY } });
    let failures = 0;
    h.model.fail = (hit) => {
      if (!investigating(hit) || materialOf(hit).entry.title !== FLAKY || failures >= times) return null;
      failures += 1;
      return SERVER_ERROR;
    };
    h.model.answer = (hit) => (secondReading(hit) ? confirmed(hit) : researched('retire'));
    // A persistent one spends its tries on the queue's backoff (0, then 10 s).
    await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state),
      { filesAt: { [REPO.sha]: { 'src/app.go': FOLDER_APP } }, checkAnchor: runnerAt([]) });
    const job = await jobOf(h, fx.jobId);
    assert.equal(job.state, 'succeeded', `the run is not ended by the model server: ${job.error ?? ''}`);
    const rows = await h.sql.query<{ unit: string; state: string; attempts: number; error_kind: string | null; error: string | null }>(
      `SELECT "unit", "state", "attempts", "error_kind", "error" FROM "wiki_model_request" WHERE "job_id" = $1 AND "step" = 'triageChallenges'`, [fx.jobId]);
    const ops = await h.prisma.wikiChangesetOp.findMany({ where: { op: 'challenge', changeset: { spaceId: fx.spaceId } } });
    const opOf = (entryId: string) => ops.find((op) => op.entryId === entryId)!;
    const flakyOp = opOf(flaky!);
    const flakyRows = rows.rows.filter((row) => row.unit.startsWith(`${flakyOp.id}#`));
    // The challenge that met no error is researched to its verdict either way.
    assert.equal((opOf(steady!).payload as { research?: { verdict: string } }).research?.verdict, 'retire');
    assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: steady! } })).status, 'retired');
    if (times === 1) {
      assert.equal(failures, 1);
      const first = flakyRows.find((row) => row.attempts > 0);
      assert.ok(first, `the first question was retried: ${JSON.stringify(flakyRows)}`);
      assert.equal(first.state, 'succeeded');
      assert.equal((flakyOp.payload as { research?: { verdict: string } }).research?.verdict, 'retire');
      assert.equal((flakyOp.payload as Prisma.JsonObject).researchFailure, undefined);
      assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: flaky! } })).status, 'retired');
    } else {
      assert.equal(failures, WIKI_MODEL_QUEUE.streamServerErrorMaxAttempts, 'tried its bounded number of times, no more');
      assert.equal(flakyRows.length, 1, 'the investigation asked no more after the request ended');
      assert.deepEqual([flakyRows[0]!.state, flakyRows[0]!.error_kind], ['failed', 'retryable']);
      const failure = (flakyOp.payload as { researchFailure?: { jobId: string; count: number; why: string } }).researchFailure;
      assert.ok(failure, 'the challenge carries its failure');
      assert.equal(failure.jobId, fx.jobId);
      assert.equal(failure.count, 1);
      assert.match(failure.why, /the model server kept failing \(stream error InternalServerError: EngineCore encountered an issue/);
      assert.equal((flakyOp.payload as Prisma.JsonObject).research, undefined);
      assert.equal(flakyOp.decision, 'pending', 'left open for a later run to ask again');
      assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: flaky! } })).status, 'active');
    }
  });
}

test('a challenge, a spot check and a swept entry whose answers fall into a loop each end unanswered alone, and the run goes on', { skip, timeout: 180_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const OLD_SHA = '1'.repeat(40);
  const fx = await fixture(h, { wholeFile: true, snapshot: { files: { 'src/app.go': FOLDER_APP }, commits: [REPO.sha, OLD_SHA] } });
  noDossiers(h, fx);
  const challenged = await pendingChallenges(h, fx, 2);
  await h.prisma.wikiEntry.update({ where: { id: challenged[0] }, data: { title: FLAKY } });
  const cards = await pendingSpotChecks(h, fx, ['add', 'add']);
  const swept = await anchoredEntries(h, fx.spaceId, randomUUID().slice(0, 8), [0, 1].map(() => [{ type: 'path', path: 'src/app.go' }]));
  for (const [i, id] of swept.entries()) {
    await h.prisma.wikiEntry.update({ where: { id }, data: { title: i === 0 ? FLAKY : 'the app starts in main', anchorCheckedRef: OLD_SHA } });
  }
  h.model.answer = (hit) => {
    if (secondReading(hit)) return confirmed(hit);
    const spot = spotCheckOf(hit);
    if (spot !== null) return spot === 0 ? STUCK : researched('keep');
    if (hit.prompt.includes('anchored_path_modified') || investigating(hit)) return materialOf(hit).entry.title === FLAKY ? STUCK : researched('keep');
    return '{"verdict": "supported", "reason": "ok"}';
  };
  await pass(h, worker(h, { wake: true, stalenessSweepMax: 25 }), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), {
    diff: { files: [{ status: 'M', path: 'src/app.go' }], docs: [] },
    filesAt: { [REPO.sha]: { 'src/app.go': FOLDER_APP }, [OLD_SHA]: { 'src/app.go': `${FOLDER_APP}// before\n` } },
    checkAnchor: runnerAt([]),
  });
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.equal((await runRow(h, fx.runId)).attempts, 1, 'in one attempt');

  const ops = await h.prisma.wikiChangesetOp.findMany({ where: { op: 'challenge', changeset: { spaceId: fx.spaceId } } });
  const payloadOf = (entryId: string) => ops.find((op) => op.entryId === entryId)!.payload as { research?: { verdict: string }; researchFailure?: { count: number; why: string } };
  assert.equal(payloadOf(challenged[0]!).researchFailure?.count, 1);
  assert.match(payloadOf(challenged[0]!).researchFailure!.why, /the answer fell into a repetition loop/u);
  assert.equal(payloadOf(challenged[1]!).research?.verdict, 'keep', 'the other challenge is settled');

  const card = (i: number) => h.prisma.wikiChangesetOp.findUniqueOrThrow({ where: { id: cards[i]!.opId } });
  assert.deepEqual([(await card(0)).decision, (await card(1)).decision], ['pending', 'auto_applied']);

  const report = (await runRow(h, fx.runId)).report as unknown as { spotChecks: Record<string, number>; staleness: Record<string, number> };
  assert.deepEqual([report.spotChecks.checked, report.spotChecks.kept, report.spotChecks.unsettled], [2, 1, 1]);
  assert.ok(report.staleness.unsettled >= 1 && report.staleness.kept >= 1, JSON.stringify(report.staleness));
  assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: swept[0] } })).status, 'active', 'left as it was');

  const { rows } = await h.sql.query<{ step: string; state: string; error_kind: string; attempts: number }>(
    `SELECT DISTINCT "step", "state", "error_kind", "attempts" FROM "wiki_model_request" WHERE "job_id" = $1 AND "state" <> 'succeeded' ORDER BY "step"`, [fx.jobId]);
  assert.deepEqual(rows, ['settleSpotChecks', 'stalenessSweep', 'triageChallenges'].map((step) => ({ step, state: 'failed', error_kind: 'other', attempts: 0 })));
});

test('a 4xx the model streams mid-answer in a challenge\'s investigation still fails the run as content', { skip, timeout: 120_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { wholeFile: true });
  noDossiers(h, fx);
  await pendingChallenges(h, fx, 1);
  h.model.fail = (hit) => (investigating(hit) ? { message: 'the prompt is too long', type: 'BadRequestError', param: null, code: 400 } : null);
  await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state),
    { filesAt: { [REPO.sha]: { 'src/app.go': FOLDER_APP } }, checkAnchor: runnerAt([]) });
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'failed');
  assert.equal(job.failure_kind, 'content');
  assert.match(job.error ?? '', /^triageChallenges: stream error BadRequestError: the prompt is too long/);
  const rows = await h.sql.query<{ state: string; attempts: number; error_kind: string }>(
    `SELECT "state", "attempts", "error_kind" FROM "wiki_model_request" WHERE "job_id" = $1 AND "step" = 'triageChallenges'`, [fx.jobId]);
  assert.deepEqual(rows.rows.map((row) => [row.state, row.attempts, row.error_kind]), [['failed', 0, 'other']], 'not retried');
});

test('a second run takes up the challenges never researched, not those whose question waits for the owner', { skip, timeout: 240_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { wholeFile: true });
  noDossiers(h, fx);
  await pendingChallenges(h, fx, 58);
  h.model.answer = () => ASKING;
  const play: RunnerPlay = { filesAt: { [REPO.sha]: { 'src/app.go': FOLDER_APP } }, checkAnchor: runnerAt([]) };
  const run = async (which: { jobId: string }) => {
    await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, which.jobId)).state), play);
    const job = await jobOf(h, which.jobId);
    assert.equal(job.state, 'succeeded', job.error ?? '');
    return takenUp(h, fx, which.jobId);
  };
  assert.deepEqual(await run(fx), places(0, 50), 'the first run investigates the 50 oldest');
  assert.deepEqual(await run(await runAgain(h, fx)), places(50, 58), 'the second one reaches the rest, and asks about none again');
  assert.deepEqual(await run(await runAgain(h, fx)), [], 'a question waiting for the owner is not asked again');
});

test('a challenge research could not settle is taken up again when its entry, its anchors or an anchored file changed, and a finding of the old method once', { skip, timeout: 240_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { wholeFile: true, snapshot: { files: { 'src/changed.go': FOLDER_APP }, commits: [REPO.sha] } });
  noDossiers(h, fx);
  const ids = await pendingChallenges(h, fx, 6);
  const [revised, anchored, touched, old, deferred] = [0, 1, 2, 3, 4];
  await h.prisma.wikiEntry.update({ where: { id: ids[touched]! }, data: { anchors: [{ type: 'path', path: 'src/changed.go' }] } });
  const opOf = (seq: number) => h.prisma.wikiChangesetOp.findFirstOrThrow({ where: { entryId: ids[seq]!, op: 'challenge' } });
  const keep = async (seq: number, held: Record<string, unknown>) => {
    const op = await opOf(seq);
    await h.prisma.wikiChangesetOp.update({ where: { id: op.id }, data: { payload: { ...(op.payload as Prisma.JsonObject), ...held } as Prisma.InputJsonObject } });
  };
  // As the first production run left it: a research row with no method, and a recommendation to escalate.
  await keep(old, { research: { verdict: 'escalate', rationale: 'The research returned no evidence rationale.', revision: 1, ref: REPO.sha, jobId: randomUUID() } });
  h.model.answer = () => UNREADABLE;
  const files = { 'src/app.go': FOLDER_APP, 'src/changed.go': FOLDER_APP };
  const run = async (which: { jobId: string }, sha: string) => {
    await pass(h, worker(h, { wake: true, stalenessSweepMax: 0 }), async () => ['succeeded', 'failed'].includes((await jobOf(h, which.jobId)).state), {
      snapshotSha: sha, filesAt: { [REPO.sha]: files, [sha]: files }, checkAnchor: runnerAt([], [REPO.sha]),
      diffs: { [REPO.sha]: { files: [{ status: 'M', path: 'src/changed.go' }], docs: [] } },
    });
    const job = await jobOf(h, which.jobId);
    assert.equal(job.state, 'succeeded', job.error ?? '');
    return takenUp(h, fx, which.jobId);
  };
  assert.deepEqual(await run(fx, REPO.sha), places(0, 6), 'the old method\'s finding is investigated again beside the rest');
  // As the last of its tries leaves each: retried no more while nothing that could change the answer has changed.
  for (const seq of places(0, 6)) {
    const { researchFailure } = (await opOf(seq)).payload as { researchFailure: Record<string, unknown> };
    await keep(seq, { researchFailure: { ...researchFailure, count: WIKI_CHALLENGE_TRIAGE.failuresMax } });
  }
  assert.deepEqual(await run(await runAgain(h, fx), REPO.sha), [], 'and the old method\'s only once');

  h.model.answer = () => ASKING;
  await h.prisma.wikiEntry.update({ where: { id: ids[revised]! }, data: { currentRevision: 2 } });
  const { anchors } = await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: ids[anchored]! } });
  await h.prisma.wikiEntry.update({ where: { id: ids[anchored]! }, data: { anchors: [...(anchors as Prisma.InputJsonArray), { type: 'path', path: 'README.md' }] } });
  const moved = 'f'.repeat(40);
  await h.sql.query('UPDATE "wiki_repo_snapshot" SET "sha" = $2 WHERE "space_id" = $1', [fx.spaceId, moved]);
  assert.deepEqual(await run(await runAgain(h, fx), moved), [revised, anchored, touched],
    'the revised entry, the one with another anchor and the one whose file changed; not the two with nothing new');

  // What a run had no room to apply is not waiting for a change.
  await keep(deferred, { research: { verdict: 'retire', rationale: 'Gone.', method: WIKI_CHALLENGE_TRIAGE.method, revision: 1, ref: moved, jobId: randomUUID(), deferred: true } });
  assert.deepEqual(await run(await runAgain(h, fx), moved), [deferred]);
});

test('a challenge whose answer cannot be read is asked again within a bound, ends as no answer rather than escalate, and stays maintenance\'s', { skip, timeout: 240_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { wholeFile: true });
  noDossiers(h, fx);
  const ids = await pendingChallenges(h, fx, 1);
  h.model.answer = () => UNREADABLE;
  const run = async (which: { jobId: string }) => {
    await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, which.jobId)).state),
      { filesAt: { [REPO.sha]: { 'src/app.go': FOLDER_APP } }, checkAnchor: runnerAt([]) });
    const job = await jobOf(h, which.jobId);
    assert.equal(job.state, 'succeeded', job.error ?? '');
    const op = await h.prisma.wikiChangesetOp.findFirstOrThrow({ where: { entryId: ids[0]!, op: 'challenge' } });
    assert.equal(op.decision, 'pending');
    return { id: op.id, asked: (await requestsOf(h, which.jobId)).filter((row) => row.step === 'triageChallenges').length,
      payload: op.payload as { research?: unknown; researchFailure?: { count: number } } };
  };
  for (let round = 1; round <= WIKI_CHALLENGE_TRIAGE.failuresMax; round += 1) {
    const { id, asked, payload } = await run(round === 1 ? fx : await runAgain(h, fx));
    assert.equal(asked, ASKS_UNTIL_FAILED, 'asked again in the run itself, within its bound');
    assert.equal(payload.research, undefined, 'the owner is shown no research that did not happen');
    assert.equal(payload.researchFailure?.count, round);
    assert.ok((await wikiMaintenanceChallenges(h.prisma, h.ownerId, { spaceId: fx.spaceId })).has(id), 'maintenance\'s, in its handled list');
  }
  assert.equal((await run(await runAgain(h, fx))).asked, 0, 'and not for ever');
});

test('the challenges production left with no answer are taken up by the next run, and settle when the agent answers prose first (2026-12-16)', { skip, timeout: 240_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { wholeFile: true });
  noDossiers(h, fx);
  const ids = await pendingChallenges(h, fx, 3);
  // As production's runs left them: what each said, under this method and the one before, after one or two runs.
  const failures = [
    { method: WIKI_CHALLENGE_TRIAGE.method, count: 1, why: 'The investigation gave no answer that could be taken: there was no JSON object with a look, a question or a verdict in it.' },
    { method: WIKI_CHALLENGE_TRIAGE.method, count: WIKI_CHALLENGE_TRIAGE.failuresMax - 1, why: 'The investigation gave no answer that could be taken: this was your last round: decide now from what you have.' },
    { method: WIKI_CHALLENGE_TRIAGE.method - 1, count: 1, why: 'The investigation gave no answer that could be taken: none of its quotes is in what you were shown, word for word.' },
  ];
  for (const [seq, failure] of failures.entries()) {
    const op = await h.prisma.wikiChangesetOp.findFirstOrThrow({ where: { entryId: ids[seq]!, op: 'challenge' } });
    await h.prisma.wikiChangesetOp.update({ where: { id: op.id }, data: { payload: { ...(op.payload as Prisma.JsonObject),
      researchFailure: { ...failure, revision: 1, state: 'state', ref: REPO.sha, jobId: randomUUID() } } } });
  }
  // qwen3.8-27b's way: a sentence saying what it will do, and the JSON only when asked for it alone.
  h.model.answer = (hit) => (secondReading(hit) ? confirmed(hit) : hit.prompt.includes('Reply now with only the JSON object')
    ? researched('keep') : 'I need to find out whether main still starts the app in src/app.go.');
  await pass(h, worker(h, { wake: true, stalenessSweepMax: 0 }), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state),
    { filesAt: { [REPO.sha]: { 'src/app.go': FOLDER_APP } }, checkAnchor: runnerAt([]) });
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.deepEqual(await takenUp(h, fx, fx.jobId), [0, 1, 2], 'every one of them is investigated again, none parked');
  for (const [seq] of failures.entries()) {
    const op = await h.prisma.wikiChangesetOp.findFirstOrThrow({ where: { entryId: ids[seq]!, op: 'challenge' } });
    const payload = op.payload as { research?: { verdict: string }; researchFailure?: unknown };
    assert.equal(op.decision, 'accepted', `${seq}: settled as a keep`);
    assert.equal(payload.research?.verdict, 'keep');
    assert.equal(payload.researchFailure, undefined, `${seq}: the failure is gone`);
  }
});

test('the agent asks the owner where it needs them; the run goes on; the answer goes back to it at once, and it continues from what it found', { skip, timeout: 240_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { wholeFile: true });
  noDossiers(h, fx);
  const ids = await pendingChallenges(h, fx, 3);
  await h.prisma.wikiEntry.update({ where: { id: ids[0]! }, data: { title: 'the app starts in src/app.go' } });
  const asks: Array<{ title: string; state: ReturnType<typeof stateOf> }> = [];
  h.model.answer = (hit) => {
    if (!investigating(hit)) return '{"verdict":"supported","reason":"ok"}';
    if (secondReading(hit)) return confirmed(hit);
    const { entry } = materialOf(hit) as { entry: { title: string } };
    const state = stateOf(hit);
    asks.push({ title: entry.title, state });
    if (entry.title !== 'the app starts in src/app.go') return researched('retire');
    // It reads first, then asks what only the owner can say, then concludes from the answer.
    if (state.owner) return researched('keep', { reason: `The owner said: ${state.owner[0]!.answer}` });
    return state.looks ? ASKING : JSON.stringify({ look: [{ search: 'main' }], why: 'What else names where the app starts?' });
  };
  const play: RunnerPlay = { filesAt: { [REPO.sha]: { 'src/app.go': FOLDER_APP } }, checkAnchor: runnerAt([]) };
  await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), play);
  assert.equal((await jobOf(h, fx.jobId)).state, 'succeeded');
  const opOf = (seq: number) => h.prisma.wikiChangesetOp.findFirstOrThrow({ where: { entryId: ids[seq]!, op: 'challenge' } });
  const waiting = await opOf(0);
  const payload = waiting.payload as { question: { id: string; text: string; found: string; why: string; answers: Array<{ label: string }> };
    investigation: { rounds: number; looks: unknown[] } };
  assert.deepEqual([payload.question.text, payload.question.found, payload.question.why, payload.question.answers.map((one) => one.label)],
    ['Should the entry go on describing how the app starts, though only one comment says so?', 'src/app.go says main starts the app, and nothing else names a start.', 'The file says so in as many words.', ['Yes', 'No']],
    'one specific question, with what it found, its suggestion first and why');
  assert.deepEqual([payload.investigation.rounds, payload.investigation.looks.length], [1, 1], 'kept where the investigation stood');
  assert.deepEqual([(await opOf(1)).decision, (await opOf(2)).decision], ['edited', 'edited'], 'the run went on with its other challenges');
  const review = await h.service.listReview(h.ownerId, fx.spaceId);
  assert.deepEqual(review.flatMap((row) => (row.ops as Array<{ id: string; decision: string }>).filter((op) => op.decision === 'pending').map((op) => op.id)),
    [waiting.id], 'the owner\'s list holds the question alone');

  const before = asks.length;
  await h.service.decide(h.ownerId, h.ownerId, waiting.changesetId,
    [{ opId: waiting.id, action: 'answer', answer: 0, question: payload.question.id }] as never, null);
  const answers = await h.prisma.wikiJob.findMany({ where: { spaceId: fx.spaceId, kind: 'maintain', state: 'queued', input: { path: ['answers'], equals: true } } });
  assert.equal(answers.length, 1, 'the answer starts a run of its own, not waiting for the next scheduled one');
  await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, answers[0]!.id)).state), play);
  assert.equal((await jobOf(h, answers[0]!.id)).state, 'succeeded');
  const resumed = asks.slice(before);
  assert.deepEqual(resumed.map((one) => one.title), ['the app starts in src/app.go'], 'that run takes up the answered challenge alone, once');
  assert.deepEqual([resumed[0]!.state.owner, resumed[0]!.state.looks?.length, resumed[0]!.state.round],
    [[{ question: 'Should the entry go on describing how the app starts, though only one comment says so?', answer: 'Yes (Keep the entry.)' }], 1, 2],
    'the answer goes back to the agent with what it had read, in the round it stopped at');
  const settled = await opOf(0);
  assert.deepEqual([settled.decision, settled.answeredBy], ['accepted', 'research'], 'it concludes and applies');
  assert.equal((settled.payload as { research: { answered?: boolean; verdict: string } }).research.answered, true);
  assert.deepEqual((await h.service.listReview(h.ownerId, fx.spaceId)).length, 0, 'and nothing is left for the owner');
});

test('what the breaker holds back of a run\'s research is taken up by the next', { skip, timeout: 240_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { activeEntries: 100, wholeFile: true });
  noDossiers(h, fx);
  await pendingChallenges(h, fx, 14);
  h.model.answer = (hit) => (secondReading(hit) ? confirmed(hit) : researched('retire'));
  const run = async (which: { jobId: string }) => {
    await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, which.jobId)).state),
      { filesAt: { [REPO.sha]: { 'src/app.go': FOLDER_APP } }, checkAnchor: runnerAt([]) });
    const job = await jobOf(h, which.jobId);
    assert.equal(job.state, 'succeeded', job.error ?? '');
    return takenUp(h, fx, which.jobId);
  };
  assert.deepEqual(await run(fx), places(0, 14));
  const left = await h.prisma.wikiChangesetOp.findMany({ where: { op: 'challenge', decision: 'pending', changeset: { spaceId: fx.spaceId } }, orderBy: { seq: 'asc' } });
  assert.ok(left.length > 0 && left.length < 14, 'the 10% breaker left some of them');
  assert.ok(left.every((op) => (op.payload as { research: { verdict: string; deferred?: boolean } }).research.deferred === true));
  assert.deepEqual(await run(await runAgain(h, fx)), left.map((op) => op.seq));
});

test('git challenge research follows a rename from the cited commit and caps the batch', { skip }, async () => {
  const h = await boot();
  await clearWork(h);
  const base = 'b'.repeat(40);
  const fx = await fixture(h, { wholeFile: true, snapshot: { files: {}, commits: [base] } });
  noDossiers(h, fx);
  const ids = await pendingChallenges(h, fx, 2);
  await h.prisma.wikiEntry.update({ where: { id: ids[0] }, data: {
    anchors: [{ type: 'path', path: 'src/old.go' }, { type: 'commit', sha: base }],
  } });
  let material: { ref: string; evidence: { base: string; diff: unknown[]; files: Record<string, unknown> } } | undefined;
  h.model.answer = hit => {
    material = materialOf(hit);
    return JSON.stringify({ verdict: 'retire', reason: 'An unrelated file proves the claim obsolete.' });
  };
  const rename = { from: 'src/old.go', path: 'src/app.go', status: 'R100' };
  await pass(h, worker(h, { wake: true, triageChallengesMax: 1 }),
    async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), {
      filesAt: { [REPO.sha]: { 'src/app.go': FOLDER_APP } }, checkAnchor: runnerAt(['src/old.go'], [base]),
      diffs: { [base]: { files: [rename], docs: [] } },
    });
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.equal(material?.ref, REPO.sha);
  assert.equal(material?.evidence.base, base);
  assert.deepEqual(material?.evidence.diff, [rename]);
  assert.equal(material?.evidence.files['src/app.go'], FOLDER_APP);
  const ops = await h.prisma.wikiChangesetOp.findMany({ where: { op: 'challenge', changeset: { spaceId: fx.spaceId } },
    orderBy: { seq: 'asc' } });
  const first = ops[0]!.payload as { research?: unknown; researchFailure?: { why: string } };
  assert.deepEqual([first.research, /its verdict object has no "evidence"/u.test(first.researchFailure?.why ?? '')], [undefined, true],
    'a retire that quotes nothing is not taken, whatever it says');
  assert.equal((ops[1]!.payload as Prisma.JsonObject).research, undefined);
  assert.ok(ops.every(op => op.decision === 'pending'));
});

test('phase 3 · repo-backed negative ops stay verifying when runner is offline and verify against origin/main when online', { skip, timeout: 120_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const ownerId = h.ownerId;
  // First run with runner offline (`workspace: false` -> snapshot === null).
  const offlineFx = await fixture(h, { workspace: false });
  noDossiers(h, offlineFx);
  const [offlineTarget] = await anchoredEntries(h, offlineFx.spaceId, randomUUID().slice(0, 8), [[{ type: 'path', path: 'src/removed.go' }]]);
  const offlineSess = randomUUID();
  await h.prisma.session.create({
    data: { id: offlineSess, title: 'active session', prompt: 'p', ownerId, creatorId: ownerId, dispatchOrigin: 'USER' },
  });
  const offlineTc = (await recordToolCall(h.sql, { sessionId: offlineSess, name: 'Bash', output: 'git status: deleted src/removed.go' })).toolUseId!;
  const offlineSub = await h.service.submitChangeset(
    { origin: 'agent', ownerId, userId: null, sessionId: offlineSess },
    offlineFx.spaceId,
    {
      rationale: 'retire while runner offline',
      ops: [{ op: 'retire', entryId: offlineTarget, baseRevision: 1, reason: 'src/removed.go deleted on origin/main', sources: [{ kind: 'tool_call', ref: offlineTc }] }],
      idempotencyKey: `p3-offline-${randomUUID()}`,
    },
  );
  const offlineOpId = (offlineSub.ops as Array<{ opId: string }>)[0].opId;
  let offlineModelCalls = 0;
  h.model.answer = () => {
    offlineModelCalls += 1;
    return '{"verdict": "unsupported", "reason": "should not be asked"}';
  };
  await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, offlineFx.jobId)).state));
  assert.equal((await jobOf(h, offlineFx.jobId)).state, 'succeeded');
  assert.equal(offlineModelCalls, 0, 'offline run never calls verifier on repo-backed negative ops');
  const offlineOpAfter = await h.prisma.wikiChangesetOp.findUniqueOrThrow({ where: { id: offlineOpId } });
  assert.equal(offlineOpAfter.decision, 'verifying', 'offline run leaves repo-backed negative op verifying (honoring noClock)');
  assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: offlineTarget } })).status, 'active');

  // Second run with online git snapshot of origin/main:
  // 1) origin/main-proven retire (anchored path src/deleted.go absent on origin/main) -> applies + withdraws doc sentence!
  // 2) unmerged-worktree retire (anchored path src/app.go still live on origin/main) -> rejected!
  // 3) unmerged-worktree supersede (no anchors / unmerged worktree claim; even if model said supported) -> rejected + successor rejected (zero proposed rows leak)!
  const onlineFx = await fixture(h, { wholeFile: true, snapshot: { files: { 'src/app.go': FOLDER_APP }, commits: [REPO.sha] } });
  noDossiers(h, onlineFx);
  const [provenRetireId, unmergedRetireId] = await anchoredEntries(h, onlineFx.spaceId, randomUUID().slice(0, 8), [
    [{ type: 'path', path: 'src/deleted.go' }],
    [{ type: 'path', path: 'src/app.go' }],
  ]);
  const [unanchoredSupId] = await anchoredEntries(h, onlineFx.spaceId, randomUUID().slice(0, 8), [[]]);
  // Attach a doc sentence via provenRetireId to verify doc withdrawal on applied retire.
  const doc = await h.prisma.wikiDoc.create({
    data: { ownerId, spaceId: onlineFx.spaceId, slug: 'phase3-retire', planId: randomUUID(), planDocId: randomUUID(), planVersion: 1, repoSha: REPO.sha },
  });
  const section = await h.prisma.wikiDocSection.create({
    data: { docId: doc.id, ownerId, key: 'phase3-retire', planSectionId: randomUUID(), materialSha256: 'a'.repeat(64), blocks: [], repoSha: REPO.sha },
  });
  const sentence = await h.prisma.wikiDocSentence.create({
    data: { ownerId, sectionId: section.id, position: 0, block: 0, status: 'sourced', text: 'The legacy file src/deleted.go handles boot.' },
  });
  await h.prisma.wikiDocFootnote.create({
    data: { ownerId, sentenceId: sentence.id, position: 0, kind: 'code', ref: 'src/app.go', sha: REPO.sha, lineStart: 1, lineEnd: 1, verdict: 'verified', quote: 'package main', checkedBy: 'runner', viaEntryId: provenRetireId },
  });

  const activeSess = randomUUID();
  await h.prisma.session.create({
    data: { id: activeSess, title: 'interactive session', prompt: 'p', ownerId, creatorId: ownerId, dispatchOrigin: 'USER' },
  });
  const tc = (await recordToolCall(h.sql, { sessionId: activeSess, name: 'Bash', output: 'local worktree change' })).toolUseId!;
  const submitted = await h.service.submitChangeset(
    { origin: 'agent', ownerId, userId: null, sessionId: activeSess },
    onlineFx.spaceId,
    {
      rationale: 'three interactive repo-backed negative ops',
      ops: [
        { op: 'retire', entryId: provenRetireId, baseRevision: 1, reason: 'src/deleted.go was deleted on origin/main.', sources: [{ kind: 'tool_call', ref: tc }] },
        { op: 'retire', entryId: unmergedRetireId, baseRevision: 1, reason: 'Deleted src/app.go in my local worktree.', sources: [{ kind: 'tool_call', ref: tc }] },
        {
          op: 'supersede',
          entryId: unanchoredSupId,
          baseRevision: 1,
          entry: { kind: 'pitfall', title: 'Unmerged worktree successor', summary: 'Claimed only in local worktree.', fields: { trigger: { paths: [], commands: ['make'] }, symptom: 's', cause: 'c', fix: 'f' } },
          sources: [{ kind: 'tool_call', ref: tc }],
        },
      ],
      idempotencyKey: `p3-online-${randomUUID()}`,
    },
  );
  const [provenOp, unmergedOp, supOp] = submitted.ops as Array<{ opId: string; entryId: string; waitsFor?: string }>;
  assert.equal(provenOp.waitsFor, 'verification');
  assert.equal(unmergedOp.waitsFor, 'verification');
  assert.equal(supOp.waitsFor, 'verification');

  const seenPrompts: string[] = [];
  h.model.answer = (hit) => {
    seenPrompts.push(hit.prompt);
    if (hit.prompt.includes('src/deleted.go') && hit.prompt.includes('(Does NOT exist on origin/main at this commit.)')) {
      return '{"verdict": "supported", "reason": "src/deleted.go does not exist on origin/main."}';
    }
    if (hit.prompt.includes('src/app.go') && hit.prompt.includes(FOLDER_APP.trim())) {
      return '{"verdict": "unsupported", "reason": "src/app.go still exists on origin/main; worktree deletion is unmerged."}';
    }
    // Even if the model were fooled into answering supported for the ungrounded worktree supersede,
    // wikiNegativeVerdictApplies MUST reject it server-side and reject the proposed successor!
    return '{"verdict": "supported", "reason": "Claimed supported without origin/main grounding."}';
  };

  await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, onlineFx.jobId)).state), {
    filesAt: { [REPO.sha]: { 'src/app.go': FOLDER_APP } },
    checkAnchor: runnerAt(['src/deleted.go']),
  });
  const doneJob = await jobOf(h, onlineFx.jobId);
  assert.equal(doneJob.state, 'succeeded', doneJob.error ?? '');
  assert.equal(seenPrompts.length, 3, 'all three negative ops inspected in WikiMaintainRun.verify()');

  // 1) origin/main-proven retire applied AND withdrew doc sentence.
  assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: provenRetireId } })).status, 'retired');
  assert.equal((await h.prisma.wikiDocSentence.findUniqueOrThrow({ where: { id: sentence.id } })).withdrawnReason, 'retired');
  // 2) unmerged-worktree retire rejected; target remains active.
  assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: unmergedRetireId } })).status, 'active');
  assert.equal((await h.prisma.wikiChangesetOp.findUniqueOrThrow({ where: { id: unmergedOp.opId } })).decision, 'rejected');
  // 3) ungrounded worktree supersede rejected server-side AND proposed successor rejected (zero proposed rows leak!).
  assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: unanchoredSupId } })).status, 'active');
  assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: supOp.entryId } })).status, 'rejected', 'zero proposed rows leak');
  assert.equal((await h.prisma.wikiChangesetOp.findUniqueOrThrow({ where: { id: supOp.opId } })).decision, 'rejected');
});

test('phase 3 · retired neighbours from the last 90 days surface in verifier prompt to prevent re-extraction', { skip, timeout: 120_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const ownerId = h.ownerId;
  const fx = await fixture(h, { wholeFile: true, snapshot: { files: { 'src/app.go': FOLDER_APP }, commits: [REPO.sha] } });
  noDossiers(h, fx);

  // Seed an entry and retire it with a clear rationale.
  const retiredTitle = 'Legacy polling worker deadlock workaround';
  const retiredId = randomUUID();
  const now = new Date();
  await h.prisma.wikiEntry.create({
    data: {
      id: retiredId,
      ownerId,
      spaceId: fx.spaceId,
      kind: 'pitfall',
      status: 'retired',
      trust: 'auto',
      currentRevision: 1,
      title: retiredTitle,
      summary: 'Old polling worker deadlocks when queue is full.',
      fields: { trigger: { paths: ['src/app.go'], commands: [] }, symptom: 'hang', cause: 'lock', fix: 'restart' },
      anchors: [{ type: 'path', path: 'src/app.go' }],
      validFrom: now,
      validTo: now,
      recordedAt: now,
      retiredAt: now,
    },
  });
  const retireCs = await h.prisma.wikiChangeset.create({
    data: { ownerId, spaceId: fx.spaceId, origin: 'owner', status: 'settled', rationale: 'retire obsolete entry', decidedAt: now },
  });
  await h.prisma.wikiChangesetOp.create({
    data: {
      ownerId,
      changesetId: retireCs.id,
      seq: 0,
      op: 'retire',
      entryId: retiredId,
      baseRevision: 1,
      payload: { op: 'retire', entryId: retiredId, baseRevision: 1, reason: 'Legacy polling worker was deleted in commit abc123 on origin/main.' },
      decision: 'auto_applied',
      decidedAt: now,
    },
  });

  // An ended session re-proposes the retired claim; WikiMaintainRun adopts and verifies it.
  const endedSess = randomUUID();
  await h.prisma.session.create({
    data: { id: endedSess, title: 'ended session', prompt: 'p', ownerId, creatorId: ownerId, dispatchOrigin: 'USER', completedAt: now },
  });
  const tc = (await recordToolCall(h.sql, { sessionId: endedSess, name: 'Bash', output: 'Legacy polling worker deadlocks when queue is full.' })).toolUseId!;
  const reSub = await h.service.submitChangeset(
    { origin: 'agent', ownerId, userId: null, sessionId: endedSess },
    fx.spaceId,
    {
      rationale: 're-extract retired claim',
      ops: [{
        op: 'add',
        entry: {
          kind: 'pitfall',
          title: retiredTitle,
          summary: 'Old polling worker deadlocks when queue is full.',
          fields: { trigger: { paths: ['src/app.go'], commands: [] }, symptom: 'hang', cause: 'lock', fix: 'restart' },
        },
        sources: [{ kind: 'tool_call', ref: tc }],
      }],
      idempotencyKey: `p3-anti-reingest-${randomUUID()}`,
    },
  );
  const reOp = (reSub.ops as Array<{ opId: string; entryId: string }>)[0];

  let promptSeen = '';
  h.model.answer = (hit) => {
    promptSeen = hit.prompt;
    if (hit.prompt.includes('## Recently retired entries (counter-examples') && hit.prompt.includes('Legacy polling worker was deleted in commit abc123 on origin/main.')) {
      return '{"verdict": "unsupported", "reason": "This claim repeats a recently retired entry whose retirement rationale still holds."}';
    }
    return '{"verdict": "supported", "reason": "No counter-example shown."}';
  };

  await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), {
    filesAt: { [REPO.sha]: { 'src/app.go': FOLDER_APP } },
    checkAnchor: runnerAt([]),
  });
  assert.equal((await jobOf(h, fx.jobId)).state, 'succeeded');
  assert.ok(promptSeen.includes('## Recently retired entries (counter-examples'), 'verifier prompt includes retired counter-example section');
  assert.ok(promptSeen.includes('Legacy polling worker was deleted in commit abc123 on origin/main.'), 'verifier prompt includes retirement rationale');
  assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: reOp.entryId } })).status, 'rejected', 're-extracted entry rejected rather than re-ingested');
});

test('phase 4 · bounded proactive staleness sweep catches path-modified Machine-Tier entries even when file still exists, respects 10% breaker and guards, and is revertible', { skip, timeout: 180_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const ownerId = h.ownerId;
  const OLD_SHA = '1'.repeat(40);
  const NEW_SHA = REPO.sha;
  const CLIENT_YML = '.github/workflows/client.yml';
  const NEW_CLIENT_YML_BODY = 'name: Client\njobs:\n  font-tokens:\n    runs-on: ubuntu-latest\n# macOS and iOS jobs removed\n';
  const OLD_CLIENT_YML_BODY = 'name: Client\njobs:\n  font-tokens:\n    runs-on: ubuntu-latest\n  swift-tests: # macOS Swift tests\n    runs-on: macos-26\n';

  const fx = await fixture(h, {
    wholeFile: true,
    snapshot: { files: { [CLIENT_YML]: NEW_CLIENT_YML_BODY, 'src/app.go': FOLDER_APP }, commits: [NEW_SHA, OLD_SHA] },
  });
  noDossiers(h, fx);

  const now = new Date();
  const oldAt = new Date(now.getTime() - 7 * 86_400_000);
  const seedEntry = async (opts: {
    title: string;
    summary: string;
    kind?: 'pitfall' | 'convention' | 'principle';
    trust?: 'auto' | 'unreviewed' | 'confirmed' | 'owner';
    authorKind?: 'maintenance' | 'owner';
    path?: string;
    checkedRef?: string;
  }) => {
    const id = randomUUID();
    const kind = opts.kind ?? 'convention';
    const path = opts.path ?? CLIENT_YML;
    const checkedRef = opts.checkedRef ?? OLD_SHA;
    const fields = kind === 'principle'
      ? { statement: opts.summary, rationale: 'Owner principle.' }
      : kind === 'pitfall'
        ? { trigger: { paths: [path], commands: [] }, symptom: 'ci red', cause: 'old config', fix: 'check workflow' }
        : { rule: opts.summary, scope: [path] };
    await h.prisma.wikiEntry.create({
      data: {
        id,
        ownerId,
        spaceId: fx.spaceId,
        kind,
        status: 'active',
        trust: opts.trust ?? 'auto',
        currentRevision: 1,
        title: opts.title,
        summary: opts.summary,
        fields,
        anchors: [{ type: 'path', path, check: { state: 'verified', ref: checkedRef, at: oldAt.toISOString() } }],
        anchorState: 'verified',
        anchorCheckedRef: checkedRef,
        anchorCheckedAt: oldAt,
        validFrom: oldAt,
        recordedAt: oldAt,
      },
    });
    await h.prisma.wikiEntryRevision.create({
      data: {
        id: randomUUID(),
        entryId: id,
        ownerId,
        revision: 1,
        title: opts.title,
        summary: opts.summary,
        fields,
        anchors: [{ type: 'path', path }],
        contentSha256: 'a'.repeat(64),
        authorKind: opts.authorKind ?? (opts.trust === 'owner' || opts.trust === 'confirmed' ? 'owner' : 'maintenance'),
        authorUserId: (opts.authorKind ?? (opts.trust === 'owner' || opts.trust === 'confirmed' ? 'owner' : 'maintenance')) === 'owner' ? ownerId : null,
        createdAt: oldAt,
      },
    });
    return id;
  };

  // 1) Machine-Tier entry whose anchored client.yml was modified on origin/main (still exists!) -> should be retired.
  const obsoleteId = await seedEntry({
    title: 'Client workflow runs macOS Swift tests on GitHub Actions',
    summary: '.github/workflows/client.yml runs macOS and iOS builds on GitHub Actions.',
  });
  // 2) Machine-Tier entry whose anchored client.yml was modified, but claim still holds -> kept & anchorCheckedRef bumped.
  const stillTrueId = await seedEntry({
    title: 'Client workflow runs font-tokens static audit on Linux',
    summary: '.github/workflows/client.yml runs font-tokens on ubuntu-latest.',
  });
  // 3) Vouched-Tier confirmed entry and principle on the same modified path -> NEVER touched.
  const confirmedId = await seedEntry({
    title: 'Confirmed owner convention on client workflow',
    summary: 'Owner confirmed workflow rule.',
    trust: 'confirmed',
    authorKind: 'owner',
  });
  const principleId = await seedEntry({
    title: 'Owner principle on client workflow',
    summary: 'Never break client workflow.',
    kind: 'principle',
    trust: 'owner',
    authorKind: 'owner',
  });

  const stalenessPrompts: string[] = [];
  h.model.answer = (hit) => {
    if (hit.prompt.includes('anchored_path_modified')) {
      if (secondReading(hit)) return confirmed(hit);
      stalenessPrompts.push(hit.prompt);
      const answersReason = 'The change is what the quote shows.';
      if (hit.prompt.includes('Client workflow runs macOS Swift tests')) {
        assert.match(materialOf(hit).evidence.commits[0].changes[CLIENT_YML], /^- .*macOS Swift tests/mu, 'what the change took out is in the question');
        return JSON.stringify({ titleNow: 'false', verdict: 'retire', evidence: [{ path: CLIENT_YML, quote: 'swift-tests: # macOS Swift tests' }], answersReason,
          rationale: `${CLIENT_YML} had its macOS Swift tests taken out.` });
      }
      return JSON.stringify({ titleNow: 'true', verdict: 'keep', evidence: [{ path: CLIENT_YML, quote: 'font-tokens:\n    runs-on: ubuntu-latest' }], answersReason,
        rationale: `${CLIENT_YML} still runs font-tokens on ubuntu-latest.` });
    }
    return '{"verdict": "supported", "reason": "ok"}';
  };

  const diffFiles = { files: [{ status: 'M', path: CLIENT_YML }], docs: [] };
  await pass(h, worker(h, { wake: true, stalenessSweepMax: 25 }), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), {
    snapshotSha: NEW_SHA,
    diff: diffFiles,
    filesAt: { [NEW_SHA]: { [CLIENT_YML]: NEW_CLIENT_YML_BODY, 'src/app.go': FOLDER_APP }, [OLD_SHA]: { [CLIENT_YML]: OLD_CLIENT_YML_BODY } },
    checkAnchor: runnerAt([]),
  });

  const doneJob = await jobOf(h, fx.jobId);
  assert.equal(doneJob.state, 'succeeded', doneJob.error ?? '');
  const reasked = stalenessPrompts.filter((prompt) => prompt.includes('\n\nYour answer was:\n<<<\n'));
  assert.equal(stalenessPrompts.length - reasked.length, 2, 'swept both path-modified Machine-Tier entries (excluding confirmed and principle)');
  // Method 7: the retire quotes only the line the change took out, no file that is there now, so it is re-asked once in the
  // same round about its grounds (reviewModes.challenge.triage.answers); the retire it holds to is taken.
  assert.equal(reasked.length, 1, 'the retire no file that is there now backs was re-asked once');
  assert.match(reasked[0]!, /Client workflow runs macOS Swift tests[^]*It retires the entry, but nothing you quoted from a file that is there now/u);

  // Obsolete entry retired via automatic maintenance changeset, and reversible via Revert run!
  const obsoleteAfter = await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: obsoleteId } });
  assert.equal(obsoleteAfter.status, 'retired', 'path-modified obsolete Machine-Tier entry retired even though file still exists');
  const sweepCs = await h.prisma.wikiChangeset.findFirstOrThrow({
    where: { ownerId, spaceId: fx.spaceId, idempotencyKey: `staleness-sweep:${fx.jobId}` },
  });
  await h.service.revertChangeset(ownerId, ownerId, sweepCs.id, null);
  const obsoleteReverted = await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: obsoleteId } });
  assert.equal(obsoleteReverted.status, 'active', 'staleness sweep retirement is reversible via Revert run');

  // Kept entry stayed active and bumped anchorCheckedRef to NEW_SHA so a second run at NEW_SHA does not re-sweep it.
  const keptAfter = await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: stillTrueId } });
  assert.equal(keptAfter.status, 'active');
  assert.equal(keptAfter.anchorCheckedRef, NEW_SHA, 'keep advances anchorCheckedRef to verified snapshot sha');

  // Vouched-Tier confirmed entry and principle were never touched.
  assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: confirmedId } })).status, 'active');
  assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: principleId } })).status, 'active');

  // Second run at NEW_SHA: kept entry is already checked at NEW_SHA, obsolete was restored by owner (owner revision > 0) -> 0 sweep calls!
  stalenessPrompts.length = 0;
  const second = await runAgain(h, fx);
  noDossiers(h, { ...fx, ...second });
  await pass(h, worker(h, { wake: true, stalenessSweepMax: 25 }), async () => ['succeeded', 'failed'].includes((await jobOf(h, second.jobId)).state), {
    snapshotSha: NEW_SHA,
    diff: diffFiles,
    filesAt: { [NEW_SHA]: { [CLIENT_YML]: NEW_CLIENT_YML_BODY, 'src/app.go': FOLDER_APP }, [OLD_SHA]: { [CLIENT_YML]: OLD_CLIENT_YML_BODY } },
    checkAnchor: runnerAt([]),
  });
  assert.equal(stalenessPrompts.length, 0, 'second run at same commit does not re-sweep verified or owner-restored entries');

  // Folder snapshot guard: staleness sweep MUST be skipped on folder snapshots without git diff.
  await seedEntry({
    title: 'Stale entry on folder snapshot',
    summary: 'Should not be swept on folder tier.',
  });
  stalenessPrompts.length = 0;
  const folderFx = await runAgain(h, fx);
  noDossiers(h, { ...fx, ...folderFx });
  const TREE_HASH = 'f'.repeat(40);
  await holdFolderSnapshot(h, fx.spaceId, TREE_HASH);
  await pass(h, worker(h, { wake: true, stalenessSweepMax: 25 }), async () => ['succeeded', 'failed'].includes((await jobOf(h, folderFx.jobId)).state), {
    snapshotSha: TREE_HASH,
    filesAt: { [TREE_HASH]: { [CLIENT_YML]: NEW_CLIENT_YML_BODY } },
    checkAnchor: runnerAt([]),
  });
  assert.equal(stalenessPrompts.length, 0, 'folder snapshot without git diff skips staleness sweep');
});

test('phase 4 · staleness sweep strictly respects 10% breaker and active extraction cooldown skips extraction while keeping triage active', { skip, timeout: 180_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const ownerId = h.ownerId;
  const OLD_SHA = '3'.repeat(40);
  const NEW_SHA = REPO.sha;
  const CLIENT_YML = '.github/workflows/client.yml';
  const BODY = 'name: Client\njobs:\n  font-tokens:\n    runs-on: ubuntu-latest # every Breaker rule is off\n';

  const fx = await fixture(h, {
    wholeFile: true,
    snapshot: { files: { [CLIENT_YML]: BODY, 'src/app.go': FOLDER_APP }, commits: [NEW_SHA, OLD_SHA] },
  });
  // Put the space into an active 24h extraction cooldown while staying Automatic.
  const futureCooldown = new Date(Date.now() + 24 * 3_600_000).toISOString();
  await h.sql.query(
    `UPDATE "wiki_space" SET "settings" = "settings" || $1::jsonb WHERE "id" = $2`,
    [JSON.stringify({ extractionCooldownUntil: futureCooldown, extractionCooldownStartedAt: new Date().toISOString() }), fx.spaceId],
  );

  // Seed 100 active Machine-Tier entries (so 10% breaker = 10 entries max), 15 of which are anchored to client.yml at OLD_SHA.
  const now = new Date();
  const oldAt = new Date(now.getTime() - 3 * 86_400_000);
  const staleIds: string[] = [];
  for (let i = 0; i < 100; i += 1) {
    const id = randomUUID();
    const isStale = i < 15;
    if (isStale) staleIds.push(id);
    const path = isStale ? CLIENT_YML : 'src/app.go';
    const checkedRef = isStale ? OLD_SHA : NEW_SHA;
    await h.prisma.wikiEntry.create({
      data: {
        id,
        ownerId,
        spaceId: fx.spaceId,
        kind: 'convention',
        status: 'active',
        trust: 'auto',
        currentRevision: 1,
        title: `Breaker test entry ${i}`,
        summary: `Rule ${i} for ${path}.`,
        fields: { rule: `Rule ${i}`, scope: [path] },
        anchors: [{ type: 'path', path, check: { state: 'verified', ref: checkedRef, at: oldAt.toISOString() } }],
        anchorState: 'verified',
        anchorCheckedRef: checkedRef,
        anchorCheckedAt: new Date(oldAt.getTime() + i * 1000),
        validFrom: oldAt,
        recordedAt: oldAt,
      },
    });
    await h.prisma.wikiEntryRevision.create({
      data: {
        id: randomUUID(),
        entryId: id,
        ownerId,
        revision: 1,
        title: `Breaker test entry ${i}`,
        summary: `Rule ${i} for ${path}.`,
        fields: { rule: `Rule ${i}`, scope: [path] },
        anchors: [{ type: 'path', path }],
        contentSha256: 'b'.repeat(64),
        authorKind: 'maintenance',
        createdAt: oldAt,
      },
    });
  }

  h.model.answer = (hit) => {
    if (hit.prompt.includes('anchored_path_modified')) {
      if (secondReading(hit)) return confirmed(hit);
      return JSON.stringify({ titleNow: 'false', verdict: 'retire', evidence: [{ path: CLIENT_YML, quote: '    runs-on: ubuntu-latest # every Breaker rule is off' }],
        answersReason: 'The change turned every rule off.', rationale: `${CLIENT_YML} turns every Breaker rule off.` });
    }
    return '{"offTopic": true}';
  };

  await pass(h, worker(h, { wake: true, stalenessSweepMax: 25 }), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state), {
    snapshotSha: NEW_SHA,
    diff: { files: [{ status: 'M', path: CLIENT_YML }], docs: [] },
    filesAt: { [NEW_SHA]: { [CLIENT_YML]: BODY, 'src/app.go': FOLDER_APP } },
    checkAnchor: runnerAt([]),
  });

  const doneJob = await jobOf(h, fx.jobId);
  assert.equal(doneJob.state, 'succeeded', doneJob.error ?? '');
  const reqs = await requestsOf(h, fx.jobId);
  assert.equal(reqs.filter((r) => r.step === 'extract').length, 0, 'active extraction cooldown skips session extraction');
  assert.equal(reqs.filter((r) => r.step === 'stalenessSweep').length, 30, 'staleness sweep still runs during extraction cooldown: each of the 15 entries is asked about, and its verdict read a second time');
  const retiredCount = await h.prisma.wikiEntry.count({ where: { id: { in: staleIds }, status: 'retired' } });
  assert.equal(retiredCount, 10, '10% circuit breaker strictly caps staleness sweep retirements at 10 of 100 active entries');
});

// ── An Automatic space's spot checks, settled by its maintenance (2026-12-17, `reviewModes.spotChecks.settled`) ──

/**
 * Pending spot checks as a review mode left them, drawn an hour ago: an add's entry at its one revision, or an amend's entry at
 * revision 2 over a revision 1 that said something else. Each entry is anchored to src/app.go and titled `spot <i> …`.
 */
async function pendingSpotChecks(h: Harness, fx: Fixture, cases: ReadonlyArray<'add' | 'amend'>, mode: 'automatic' | 'tiered' = 'automatic'):
  Promise<Array<{ entryId: string; opId: string }>> {
  const ownerId = h.ownerId;
  const ids = await anchoredEntries(h, fx.spaceId, randomUUID().slice(0, 8), cases.map(() => [{ type: 'path', path: 'src/app.go' }]));
  const drawn = new Date(Date.now() - 3_600_000);
  const group = await h.prisma.wikiChangeset.create({ data: { ownerId, spaceId: fx.spaceId, origin: 'maintenance', status: 'pending',
    createdAt: drawn, expiresAt: new Date(Date.now() + 14 * 86_400_000) } });
  const made: Array<{ entryId: string; opId: string }> = [];
  for (const [seq, op] of cases.entries()) {
    const entryId = ids[seq]!;
    const title = `spot ${seq} main starts the app`;
    const revision = (n: number, summary: string) => ({ ownerId, entryId, revision: n, title, summary, fields: { definition: 'x', boundaries: 'y' },
      topics: [], aliases: [], anchors: [{ type: 'path', path: 'src/app.go' }], contentSha256: String(n).repeat(64), authorKind: 'system' });
    if (op === 'add') {
      await h.prisma.wikiEntryRevision.create({ data: revision(1, 'a live entry') });
    } else {
      await h.prisma.wikiEntryRevision.createMany({ data: [revision(1, 'the app used to start elsewhere'), revision(2, 'a live entry')] });
    }
    await h.prisma.wikiEntry.update({ where: { id: entryId }, data: { title, currentRevision: op === 'add' ? 1 : 2, trust: 'auto' } });
    const row = await h.prisma.wikiChangesetOp.create({ data: {
      ownerId, changesetId: group.id, seq, op, decision: 'pending', appliedByMode: mode, spotCheck: true, resultRevision: op === 'add' ? 1 : 2,
      ...(op === 'add' ? { resultEntryId: entryId, payload: { entry: { kind: 'concept', title, summary: 'a live entry' } } }
        : { entryId, baseRevision: 1, payload: { changes: { summary: 'a live entry' } } }),
      ...(mode === 'automatic' ? { verificationVerdict: 'supported', verificationReason: 'src/app.go says so.', verificationModel: 'qwen',
        verifiedAt: drawn } : {}),
    } });
    made.push({ entryId, opId: row.id });
  }
  return made;
}

/** Whether a prompt is one of a spot check's investigation, and the place of its entry among `pendingSpotChecks`. */
const spotCheckOf = (hit: Hit): number | null => {
  if (!hit.prompt.startsWith('{"trigger":"spot_check"')) return null;
  return Number(/spot (\d+) main starts the app/u.exec(String(materialOf(hit).entry.title))?.[1] ?? -1);
};

/** The owner's rejected spot checks of the space: an earlier sample, two of the ten the window reads, answered in Review. */
async function ownerRejectedSpotChecks(h: Harness, fx: Fixture, count: number): Promise<void> {
  const seeded = await pendingSpotChecks(h, fx, Array.from({ length: count }, () => 'add' as const));
  // Only the answers matter to the rate; the entries are left as they were.
  for (const { opId } of seeded) {
    await h.prisma.wikiChangesetOp.update({ where: { id: opId }, data: { decision: 'rejected', decisionReason: 'not_true', decidedAt: new Date() } });
  }
}

test('an Automatic space\'s next maintenance run researches its pending spot checks and settles them as its own decisions, with Undo, never counted toward the owner\'s reject rate nor tripping the mode', { skip, timeout: 240_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const ownerId = h.ownerId;
  const fx = await fixture(h, { wholeFile: true });
  noDossiers(h, fx);
  // Two of the ten answers the reject rate reads were the owner's rejections already: two more counted would trip it.
  await ownerRejectedSpotChecks(h, fx, 2);
  const cards = await pendingSpotChecks(h, fx, ['add', 'add', 'amend', 'amend']);
  const verdicts = ['keep', 'retire', 'retire', 'amend'] as const;
  const asked: number[] = [];
  h.model.answer = (hit) => {
    const which = spotCheckOf(hit);
    if (which === null) return '{"verdict": "supported", "reason": "ok"}';
    if (secondReading(hit)) return confirmed(hit);
    asked.push(which);
    const material = materialOf(hit);
    assert.equal(material.evidence.files['src/app.go'], FOLDER_APP, 'the same evidence a challenge starts from');
    if (which >= 2) assert.equal(material.applied.before.summary, 'the app used to start elsewhere', 'an amend\'s question says what it replaced');
    return researched(verdicts[which]!);
  };
  await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state),
    { filesAt: { [REPO.sha]: { 'src/app.go': FOLDER_APP } }, checkAnchor: runnerAt([]) });
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.deepEqual([...new Set(asked)].sort(), [0, 1, 2, 3], 'every pending spot check was researched');
  assert.ok((await requestsOf(h, fx.jobId)).some((row) => row.step === 'settleSpotChecks'), 'on the run\'s own step');

  const ops = await Promise.all(cards.map(({ opId }) => h.prisma.wikiChangesetOp.findUniqueOrThrow({ where: { id: opId } })));
  const entries = await Promise.all(cards.map(({ entryId }) => h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: entryId } })));
  // Keep: the card settled by research, the op standing as any its verdict applied, the entry untouched and NOT confirmed.
  assert.deepEqual([ops[0]!.decision, ops[0]!.answeredBy], ['auto_applied', 'research']);
  assert.deepEqual([entries[0]!.status, entries[0]!.trust, entries[0]!.currentRevision], ['active', 'auto', 1]);
  assert.equal((ops[0]!.payload as { spotCheckResearch: { verdict: string } }).spotCheckResearch.verdict, 'keep');
  // Retire of an add: undone, as Reject would, but retired by maintenance; the card rejected by research.
  assert.deepEqual([ops[1]!.decision, ops[1]!.decisionReason, ops[1]!.answeredBy], ['rejected', 'not_true', 'research']);
  assert.equal(entries[1]!.status, 'retired');
  // Retire of an amend: the revision it replaced put back, unreviewed.
  assert.deepEqual([ops[2]!.decision, ops[2]!.answeredBy], ['rejected', 'research']);
  assert.deepEqual([entries[2]!.status, entries[2]!.summary, entries[2]!.trust, entries[2]!.currentRevision],
    ['active', 'the app used to start elsewhere', 'unreviewed', 3]);
  // Amend: maintenance's revision with the new text, the entry keeping its trust.
  assert.deepEqual([ops[3]!.decision, ops[3]!.answeredBy], ['auto_applied', 'research']);
  assert.deepEqual([entries[3]!.summary, entries[3]!.trust, entries[3]!.currentRevision], ['The app starts here.', 'auto', 3]);
  const authors = await h.prisma.wikiEntryRevision.findMany({ where: { entryId: { in: [cards[2]!.entryId, cards[3]!.entryId] }, revision: 3 } });
  assert.deepEqual(authors.map((row) => row.authorKind), ['system', 'system'], 'maintenance\'s own revisions, never the owner\'s');

  // The run's record: one changeset of maintenance's own ops, each naming the card it settled, each undoable alone.
  const record = await h.prisma.wikiChangeset.findFirstOrThrow({ where: { ownerId, idempotencyKey: `spot-check-triage:${fx.jobId}` },
    include: { ops: { orderBy: { seq: 'asc' } } } });
  assert.equal(record.origin, 'maintenance');
  assert.deepEqual(record.ops.map((op) => [op.op, (op.payload as { settlesSpotCheck: string }).settlesSpotCheck, op.appliedByMode]),
    [['retire', cards[1]!.opId, 'automatic'], ['amend', cards[2]!.opId, 'automatic'], ['amend', cards[3]!.opId, 'automatic']]);
  const read = await new WikiRunReads(h.prisma as unknown as PrismaService).changeset(ownerId, record.id, null);
  assert.deepEqual([...(read.undoableOpIds as string[])].sort(), record.ops.map((op) => op.id).sort());
  const keptRun = await new WikiRunReads(h.prisma as unknown as PrismaService).changeset(ownerId, ops[0]!.changesetId, null);
  assert.ok((keptRun.undoableOpIds as string[]).includes(cards[0]!.opId), 'a kept card\'s op is undoable alone in its own run');
  const report = (await runRow(h, fx.runId)).report as unknown as { spotChecks: Record<string, number> };
  assert.deepEqual(report.spotChecks, { checked: 4, kept: 1, amended: 1, retired: 2, unsettled: 0, deferred: 0, conflict: 0 });

  // Not the owner's answers: the mode stands, and an owner's rejection now reads three of ten, not five — no trip.
  const settings = async () => (await h.prisma.wikiSpace.findUniqueOrThrow({ where: { id: fx.spaceId } })).settings as Record<string, unknown>;
  assert.equal((await settings()).reviewMode, 'automatic');
  const [fresh] = await pendingSpotChecks(h, fx, ['add']);
  await h.service.rejectEntry(ownerId, ownerId, fresh!.entryId, { reason: 'not_true' }, null);
  assert.equal((await settings()).reviewMode, 'automatic', 'maintenance\'s rejections are out of the reject rate\'s window');

  // Undo takes maintenance's retire back alone.
  const retireOp = record.ops[0]!;
  await h.service.revertChangeset(ownerId, ownerId, record.id, null, retireOp.id);
  assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: cards[1]!.entryId } })).status, 'active', 'Undo restores the entry');
});

test('a Tiered space\'s spot checks stay the owner\'s: its maintenance run leaves them alone', { skip, timeout: 240_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { wholeFile: true, reviewMode: 'tiered' });
  noDossiers(h, fx);
  const [card] = await pendingSpotChecks(h, fx, ['add'], 'tiered');
  h.model.answer = (hit) => (spotCheckOf(hit) === null ? '{"verdict": "supported", "reason": "ok"}' : researched('retire'));
  await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, fx.jobId)).state),
    { filesAt: { [REPO.sha]: { 'src/app.go': FOLDER_APP } }, checkAnchor: runnerAt([]) });
  const job = await jobOf(h, fx.jobId);
  assert.equal(job.state, 'succeeded', job.error ?? '');
  assert.equal((await requestsOf(h, fx.jobId)).filter((row) => row.step === 'settleSpotChecks').length, 0, 'nothing researched');
  const op = await h.prisma.wikiChangesetOp.findUniqueOrThrow({ where: { id: card!.opId } });
  assert.deepEqual([op.decision, op.answeredBy], ['pending', null]);
  assert.equal((op.payload as Record<string, unknown>).spotCheckResearch, undefined);
  assert.equal((await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: card!.entryId } })).status, 'active');
  assert.equal(await h.prisma.wikiChangeset.count({ where: { idempotencyKey: `spot-check-triage:${fx.jobId}` } }), 0);
});

test('a spot check whose investigation gives no answer stays pending as it was, and a later run asks again within failuresMax', { skip, timeout: 240_000 }, async () => {
  const h = await boot();
  await clearWork(h);
  const fx = await fixture(h, { wholeFile: true });
  noDossiers(h, fx);
  const [card] = await pendingSpotChecks(h, fx, ['add']);
  h.model.answer = (hit) => (spotCheckOf(hit) === null ? '{"verdict": "supported", "reason": "ok"}' : UNREADABLE);
  const run = async (which: { jobId: string }) => {
    await pass(h, worker(h, { wake: true }), async () => ['succeeded', 'failed'].includes((await jobOf(h, which.jobId)).state),
      { filesAt: { [REPO.sha]: { 'src/app.go': FOLDER_APP } }, checkAnchor: runnerAt([]) });
    const job = await jobOf(h, which.jobId);
    assert.equal(job.state, 'succeeded', job.error ?? '');
    const op = await h.prisma.wikiChangesetOp.findUniqueOrThrow({ where: { id: card!.opId } });
    assert.deepEqual([op.decision, op.answeredBy, op.decidedAt], ['pending', null, null], 'the card is left as it is');
    return { asked: (await requestsOf(h, which.jobId)).filter((row) => row.step === 'settleSpotChecks').length,
      payload: op.payload as { spotCheckResearch?: unknown; spotCheckResearchFailure?: { count: number } } };
  };
  for (let round = 1; round <= WIKI_CHALLENGE_TRIAGE.failuresMax; round += 1) {
    const { asked, payload } = await run(round === 1 ? fx : await runAgain(h, fx));
    assert.ok(asked > 0, `run ${round} asked`);
    assert.equal(payload.spotCheckResearch, undefined);
    assert.equal(payload.spotCheckResearchFailure?.count, round);
  }
  assert.equal((await run(await runAgain(h, fx))).asked, 0, 'and not for ever');
  const entry = await h.prisma.wikiEntry.findUniqueOrThrow({ where: { id: card!.entryId } });
  assert.deepEqual([entry.status, entry.trust, entry.currentRevision], ['active', 'auto', 1]);
});
