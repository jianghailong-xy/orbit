/**
 * Landing through a pull request, on real PostgreSQL (docs/design/protected-branch-landing.md §3, §4, §13). GitHub is
 * faked through `GithubClient`'s injected fetch, as the GitHub specs do; every row is written by the code under test
 * except the fixture's project, task, sessions and the App's saved configuration.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/github/pull-request-landing.pg.spec.ts
 *
 * What it is held to:
 *   The landings into main are what a protected main refuses: a MAIN line's task-branch candidate, checked clean and
 *   confirmed by the owner, whose LAND_PROMOTION the runner claims (design §3's table). A LAND_TASK lands on the
 *   project's own branch.
 *
 *   (1) §3 at the hand-out: a runner without integration-pull-request/v1 is handed today's command and nothing is
 *       recorded; with it, an installation that has not accepted the permissions, an Orbit branch and a workspace not
 *       cloned from GitHub land PUSH; a GitHub workspace whose installation granted them lands PULL_REQUEST, its
 *       landing branch named after the landing session, both recorded on the job.
 *   (2) J-T14: the runner's PULL_REQUEST result moves the job to PULL_REQUEST and writes the subject's pull request
 *       row (OPENING, head, base, tested tree, GitHub's refusal); no runner holds it (a late report is STALE_CLAIM); it
 *       is in flight (no second landing is queued for the task's branch, the in-flight read says PULL_REQUEST, never
 *       timed out, waiting for checks; the landing view carries the pull request); a PULL_REQUEST from an attempt
 *       handed out PUSH is refused.
 *   (3) The door opens the pull request as the App (head orbit/land/<id>, base main, the task's title), waits while
 *       the required checks run and while a review is required, merges with sha = the pushed head once GitHub allows,
 *       and on GitHub's merged answer lands the job (J-T15): LANDED with GitHub's commit, a receipt recorded by SERVER
 *       naming the pull request, the pull request MERGED, the landing branch deleted, the landing settled, and the
 *       task reading as on main.
 *   (4) The merge method: a method the repository refuses is replaced by the next it allows.
 *   (5) §4.4's recorded exception: a merge whose tree is not the tested tree lands with the real tree and opens the
 *       INTEGRATION_ERROR item that asks for the project's check on main.
 *   (6) A stop fact on a waiting job ends it CANCELLED, and the door merges no pull request nobody waits on.
 *   (7) A session's Merge (§4.6): its command is handed the session's landing branch, and GitHub's merge records
 *       `merged` and a MERGED receipt by SERVER whose target_sha_after is GitHub's commit.
 *   (8) The webhook: the signature over the raw bytes, a redelivery de-duplicated, an unknown repository dropped, and
 *       the pull requests a delivery is about read again.
 *   (9) The re-read's cadence with a fake clock: every minute when no delivery arrived in the last hour, every ten
 *       minutes while deliveries arrive.
 *
 * The failure paths (design §4.2 J-T16 to J-T20, §4.5, §4.6 under D5):
 *  (10) J-T16: a required check that fails on the pull request ends the landing CHECK_FAILED with the GitHub check and
 *       its Actions log (redacted) in its checks; the item goes to the task's own work session (W4), whose landing-fix
 *       turn names the check, its failure lines, the log and the pull request that stays open (W6); the fix — the
 *       candidate W7 queues — is handed the open pull request, pushes to the same landing branch, and that same pull
 *       request merges.
 *  (11) J-T17: a pull request GitHub reports behind ends its attempt ERROR / TARGET_MOVED and queues the next
 *       generation under the same confirmation, into the same pull request, with no item and not counted (three
 *       catch-ups in a row block nothing); a merge GitHub refuses because the base moved is counted, and the third
 *       blocks the candidate.
 *  (12) J-T19 and J-T20: closed on GitHub ends the landing ERROR / PULL_REQUEST_CLOSED naming who closed it, the row
 *       CLOSED; a head Orbit did not push ends it ERROR / PULL_REQUEST_HEAD_CHANGED and nothing is merged. Each opens
 *       its item.
 *  (13) A required review: the landing waits, reads WAITING_FOR_REVIEW with the pull request's link, the owner is told
 *       once with the link however often it is read, and the approval merges it.
 *  (14) A session's Merge (§4.6, D5): a failing check records `error` naming it and hands the log to the session as
 *       one turn per head, whose own transaction owes the merge after the turn, at most two rounds; a moved target
 *       queues the merge again; closed records `error` with who closed it.
 *  (21) A project's landing attempt (LAND_CANDIDATE) waiting on its pull request: cancelling the candidate ends the job
 *       in the same transaction, and from then on a pull request GitHub would merge is not merged and one that starts
 *       to need a review tells nobody. The same holds for a settled landing or a candidate no longer in PULL_REQUEST
 *       whose job still says PULL_REQUEST, and for a candidate whose task was reopened, cancelled, deleted or moved.
 *
 * What Orbit leaves behind on GitHub (design §4.8, agent-first-landing.md §7.4):
 *  (22) A Smart Catch-Up goes on in its parent's pull request: the row moves to the child's landing with the child, the
 *       child is handed the branch the pull request is on, leased on what Orbit pushed there, and the new head's title
 *       and body are the child's. The parent's landing still links it, and one pull request lands both.
 *  (23) A landing that settles without its pull request closes it at once, with a comment saying why, and deletes its
 *       branch: a failed check, a head Orbit did not push, main moving once too often, a cancelled, superseded, declined
 *       or conflicting candidate, a cancelled or deleted task.
 *  (24) GitHub is asked first: a pull request a person merged, even in the instant before the close, is recorded MERGED.
 *       One GitHub did not close, or whose branch it did not delete, stays open here and the next re-read finishes it,
 *       with one comment. One that was never numbered is closed by its branch.
 *  (25) An attempt stopped after it pushed its landing branch opens no pull request, and the branch is deleted, unless an
 *       open pull request is on it or another attempt may be pushing it.
 *  (26) A session's pull request is closed once the session is deleted, moved to another repository, or merged into the
 *       same branch another way; one whose Merge failed, is under way or went into another branch keeps it.
 *
 * What a deploy cleans up (design §4.8, migration 2392):
 *  (27) A landing whose candidate ended but whose job still waits on the pull request is settled and its job cancelled,
 *       by the migration for the ones already there and by the candidate reaper after it, and so is the landing of a
 *       cancelled, deleted or moved task whose merge was called back; the next re-read closes the pull request and
 *       deletes its branch. A live one keeps all three.
 *  (28) The re-read deletes the branch of every merged or closed pull request not known to be gone, a batch at a time,
 *       and records it. A branch in use is left, and one GitHub refuses waits an hour behind the others.
 *  (29) The leading process sweeps `orbit/land/*` once: what no pull request, landing in flight or session's Merge uses
 *       is deleted, and nothing else.
 *
 * While another landing holds main (docs/design/parallel-landing-queue.md §3.12):
 *  (30) A pull request GitHub would merge stays open and takes a place in the line; the holder lands; then it goes in on
 *       its turn, once, and afterwards pull requests merge at once again.
 *  (31) A LAND_PROMOTION job is not handed out while main is held, and is in its turn afterwards, behind the pull request
 *       that waited longer. One claimed in the instant the hold was taken is given back.
 *  (32) A hold being taken waits for a merge Orbit has asked GitHub for, and gives up on it after 2 minutes.
 *  (34) With no repository switched on, or a hold that cannot be read, a pull request merges as soon as GitHub allows and a
 *       LAND_PROMOTION job is handed out at once, whatever hold is there.
 */
process.env.PROVIDER_SECRET_KEY = process.env.PROVIDER_SECRET_KEY || `pull-request-landing-pg-${Math.random()}`;
process.env.PUBLIC_ORIGIN = 'https://orbit.example.test';

import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Logger } from '@nestjs/common';
import { RunnerStatus, type PrismaClient } from '@prisma/client';
import { RunStatus, uuidToBase62 } from '@orbit/shared';
import {
  INTEGRATION_PULL_REQUEST_CAPABILITY, PUSH_AS_ME_CAPABILITY, SESSION_MERGE_PULL_REQUEST_CAPABILITY, type IntegrationCheckResult,
  type IntegrationJobCommand,
} from '@orbit/shared';
import { Client } from 'pg';
import { prismaClientFor } from '../prisma/prisma-client';
import { decryptSecret, encryptSecret } from '../providers/provider-crypto';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import {
  IntegrationJobRefused,
  IntegrationJobRelay,
  applyIntegrationJobResult,
  receiveIntegrationJobProgress,
} from '../runner-api/integration-job-relay';
import { IntegrationAbandonAftermath } from '../runner-api/integration-abandon-aftermath';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { INTEGRATION_JOB_CLAIM, INTEGRATION_PROGRESS_V2, enqueueForDoneTask } from '../projects/project-integration-job';
import { readInFlightJobs, stopInFlightJob } from '../projects/project-integration-line';
import { readLandingView } from '../projects/landing-view';
import { ensureLandingSession } from '../projects/landing-session';
import { MAX_TOTAL_CATCH_UP_LINEAGE } from '../projects/landing-candidate';
import { LandingCandidateService } from '../projects/landing-candidate.service';
import { ProjectIntegrationRetryController } from '../projects/project-integration-retry.controller';
import { readTaskIntegrationViews } from '../projects/project-task-integration';
import { ProjectPromotionService } from '../projects/project-promotion.service';
import { reapLandingHolds, releaseHold } from '../projects/landing-hold';
import type { LandingHoldLineService } from '../projects/landing-hold-line.service';
import { candidateHolds, landingHoldDtos, personReading } from '../projects/landing-hold-view';
import { after, landingHoldFigures, landingHoldWorld } from '../test-support/landing-hold-world';
import { recordSessionMergePullRequest } from '../projects/pull-request-landing';
import { landingFixMessage, readLandingFixFacts } from '../projects/landing-fix-turn';
import { queueTaskBranchCandidate } from '../projects/project-integration-job';
import { supersedeLiveCandidates } from '../projects/project-promotion.service';
import { pullRequestFixTurnId } from '../sessions/pull-request-fix-turn';
import { GITHUB_API, GITHUB_WEB, GithubClient } from './github-api.client';
import { GithubAppConfigService } from './github-app-config.service';
import { GithubConnectionService } from './github-connection.service';
import { landingPerson } from './landing-person';
import { FIRST_REFUSAL_ALERT, PushAsMeService, SECOND_REQUEST_ALERT } from './push-as-me.service';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { WorkspacesController } from '../workspaces/workspaces.controller';
import { hashPassword } from '../common/crypto.util';
import { sanitizeWorkspaceWrite } from '../runner-api/runner-agents.controller';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { GithubInstallationGrants } from './github-installation-grants';
import { GithubWebhookService } from './github-webhook';
import {
  BRANCH_CLEANUP_BATCH, BRANCH_CLEANUP_RETRY_MS, PullRequestDoorService, REREAD_TICK_MS, REREAD_WITHOUT_DELIVERIES_MS, REREAD_WITH_DELIVERIES_MS,
} from './pull-request-door.service';

const URL_ = process.env.COORDINATOR_PG_URL;
const SHA = (seed: string) => createHmac('sha1', 'pr').update(seed).digest('hex');
const WORK_REPORTED = [{ path: 'src/a.ts', status: 'M', additions: 3, deletions: 1 }];
/** The task branch's tip the owner confirms, and main's tip it was checked and pushed on. */
const WORK_TIP = SHA('the task branch tip');
const UPSTREAM_TIP = SHA('main before the landing');
const GREEN_CHECK: IntegrationCheckResult = {
  name: 'MERGE_CHECK', command: 'npm test', expectedExitCode: 0, exitCode: 0, timedOut: false, durationMs: 1_200, outputTail: 'ok\n',
};

// ── GitHub, faked ─────────────────────────────────────────────────────────────────────────────────────────────────

interface FakePull {
  number: number;
  head: string;
  base: string;
  headSha: string;
  title: string;
  body: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  mergedBy: string | null;
  mergeCommit: { oid: string; tree: string } | null;
  closedBy?: string | null;
  comments: string[];
}

/** What GitHub says about a pull request's merge: one scenario a case sets. */
interface Scenario {
  mergeStateStatus: string;
  reviewDecision: string | null;
  checks: Array<{ name: string; required: boolean; status: string; conclusion: string | null; jobId?: number; summary?: string }>;
  baseSha: string | null;
  /** GitHub's `mergeable`; MERGEABLE unless a case says otherwise. */
  mergeable?: string;
  /** The merge call answers 405 "Base branch was modified" (J-T17, counted). */
  baseModified?: boolean;
  allowed: { merge: boolean; rebase: boolean; squash: boolean };
  /** Methods the merge call answers 405 "… not allowed" for. */
  refuses: string[];
  /** The tree GitHub's merge commit holds; the tested tree unless a case says otherwise. */
  mergeTree: (pull: FakePull) => string;
}

class PullRequestGithub {
  readonly calls: Array<{ method: string; path: string; body: unknown }> = [];
  readonly pulls: FakePull[] = [];
  readonly granted = new Map<number, Record<string, string>>();
  readonly repos = new Map<number, string>();
  readonly scenarios = new Map<string, Scenario>();
  readonly deleted: string[] = [];
  /** The branches a repository holds, for the listing by prefix; a delete takes one away. */
  readonly branches = new Map<string, string[]>();
  /** An outage a case turns on: GitHub answers 502 to every `METHOD path` this matches. */
  down: RegExp | null = null;
  /** What happens to a pull request in the instant before GitHub takes Orbit's close, and the status it refuses it with. */
  onClose: ((pull: FakePull) => number | void) | null = null;
  /** What GitHub does before it answers a merge. */
  onMerge: (() => Promise<void>) | null = null;
  /** The GitHub Actions jobs' logs, by job id. */
  readonly logs = new Map<number, string>();
  private nextNumber = 100;
  /** §16 Q1: the user-token refreshes and revokes GitHub was asked for, in order, and how it answers them. */
  readonly tokenCalls: Array<{ kind: 'REFRESH'; refreshToken: string } | { kind: 'REVOKE'; accessToken: string; basic: string }> = [];
  refreshFails = false;
  revokeFails = false;
  private nextToken = 1;

  scenario(fullName: string): Scenario {
    let held = this.scenarios.get(fullName);
    if (!held) {
      held = {
        mergeStateStatus: 'BLOCKED', reviewDecision: null, checks: [], baseSha: null,
        allowed: { merge: true, rebase: true, squash: true }, refuses: [], mergeTree: () => '',
      };
      this.scenarios.set(fullName, held);
    }
    return held;
  }

  readonly fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    if (url.origin === GITHUB_WEB && url.pathname === '/login/oauth/access_token' && method === 'POST') {
      const form = new URLSearchParams(String(init?.body ?? ''));
      assert.equal(form.get('grant_type'), 'refresh_token');
      this.tokenCalls.push({ kind: 'REFRESH', refreshToken: form.get('refresh_token') ?? '' });
      if (this.refreshFails) {
        return new Response(JSON.stringify({ error: 'bad_refresh_token' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      const n = this.nextToken++;
      return new Response(JSON.stringify({
        access_token: `ghu_rotated${n}${'x'.repeat(26)}`, expires_in: 28_800,
        refresh_token: `ghr_rotated${n}${'y'.repeat(26)}`, refresh_token_expires_in: 15_638_400, token_type: 'bearer', scope: '',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    assert.equal(url.origin, GITHUB_API, `the door reached ${url.origin}`);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    this.calls.push({ method, path: url.pathname + url.search, body });
    const json = (status: number, value: unknown) =>
      new Response(value === undefined ? null : JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
    if (this.down?.test(`${method} ${url.pathname}`)) return json(502, { message: 'Server Error' });
    let match: RegExpMatchArray | null;
    if (method === 'DELETE' && /^\/applications\/[^/]+\/token$/.test(url.pathname)) {
      const headers = new Headers(init?.headers);
      this.tokenCalls.push({ kind: 'REVOKE', accessToken: body.access_token, basic: headers.get('authorization') ?? '' });
      return this.revokeFails ? json(500, { message: 'Server Error' }) : new Response(null, { status: 204 });
    }
    if (method === 'GET' && (match = url.pathname.match(/^\/app\/installations\/(\d+)$/))) {
      const id = Number(match[1]);
      return json(200, { id, account: { login: 'owner', type: 'User' }, permissions: this.granted.get(id) ?? { contents: 'write', metadata: 'read' } });
    }
    if (method === 'POST' && (match = url.pathname.match(/^\/app\/installations\/(\d+)\/access_tokens$/))) {
      return json(201, { token: `ghs_${randomBytes(8).toString('hex')}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    }
    if (method === 'GET' && (match = url.pathname.match(/^\/repositories\/(\d+)$/))) {
      const fullName = this.repos.get(Number(match[1]));
      return fullName ? json(200, { full_name: fullName, default_branch: 'main' }) : json(404, { message: 'Not Found' });
    }
    if ((match = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/pulls$/))) {
      const fullName = match[1];
      if (method === 'GET') {
        const head = (url.searchParams.get('head') ?? '').split(':')[1];
        return json(200, this.pulls.filter((pull) => pull.state === 'OPEN' && pull.head === head && `${fullName}` !== '')
          .map((pull) => ({ number: pull.number, html_url: `https://github.com/${fullName}/pull/${pull.number}`, head: { sha: pull.headSha } })));
      }
      if (method === 'POST') {
        const pull: FakePull = {
          number: this.nextNumber++, head: body.head, base: body.base, headSha: this.headOf(body.head), title: body.title,
          body: body.body, state: 'OPEN', mergedBy: null, mergeCommit: null, comments: [],
        };
        this.pulls.push(pull);
        return json(201, { number: pull.number, html_url: `https://github.com/${fullName}/pull/${pull.number}`, head: { sha: pull.headSha } });
      }
    }
    if (method === 'PATCH' && (match = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/pulls\/(\d+)$/))) {
      const pull = this.pulls.find((row) => row.number === Number(match![1]))!;
      if (body.state === 'closed') {
        const refused = this.onClose?.(pull);
        if (refused) return json(refused, { message: 'Validation Failed' });
        if (pull.state === 'OPEN') Object.assign(pull, { state: 'CLOSED', closedBy: 'orbit-pr-fake' });
      }
      Object.assign(pull, { title: body.title ?? pull.title, body: body.body ?? pull.body });
      return json(200, { number: pull.number, state: pull.state === 'OPEN' ? 'open' : 'closed', merged: pull.state === 'MERGED' });
    }
    if (method === 'POST' && (match = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments$/))) {
      this.pulls.find((row) => row.number === Number(match![1]))!.comments.push(body.body);
      return json(201, { id: 1 });
    }
    if (method === 'PUT' && (match = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/merge$/))) {
      const scenario = this.scenario(match[1]);
      const pull = this.pulls.find((row) => row.number === Number(match![2]))!;
      await this.onMerge?.();
      if (scenario.baseModified) return json(405, { message: 'Base branch was modified. Review and try the merge again.' });
      if (scenario.refuses.includes(body.merge_method)) {
        return json(405, { message: `${body.merge_method[0].toUpperCase()}${body.merge_method.slice(1)} merges are not allowed on this repository.` });
      }
      if (body.sha !== pull.headSha) return json(409, { message: 'Head branch was modified. Review and try the merge again.' });
      pull.state = 'MERGED';
      pull.mergedBy = 'orbitd-cloud[bot]';
      pull.mergeCommit = { oid: SHA(`merge-${pull.number}`), tree: scenario.mergeTree(pull) };
      return json(200, { sha: pull.mergeCommit.oid, merged: true, message: 'Pull Request successfully merged' });
    }
    if (method === 'GET' && (match = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/actions\/jobs\/(\d+)\/logs$/))) {
      const log = this.logs.get(Number(match[1]));
      return log === undefined ? json(404, { message: 'Not Found' }) : new Response(log, { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    if (method === 'GET' && (match = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/git\/matching-refs\/heads\/(.+)$/))) {
      const prefix = decodeURIComponent(match[2]);
      return json(200, (this.branches.get(match[1]) ?? []).filter((name) => name.startsWith(prefix))
        .map((name) => ({ ref: `refs/heads/${name}`, object: { type: 'commit', sha: SHA(name) } })));
    }
    if (method === 'DELETE' && (match = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/git\/refs\/heads\/(.+)$/))) {
      const name = decodeURIComponent(match[2]);
      const held = this.branches.get(match[1]);
      if (held && !held.includes(name)) return json(422, { message: 'Reference does not exist' });
      held?.splice(held.indexOf(name), 1);
      this.deleted.push(name);
      return new Response(null, { status: 204 });
    }
    if (method === 'POST' && url.pathname === '/graphql') {
      const { owner, name, number } = body.variables as { owner: string; name: string; number: number };
      const fullName = `${owner}/${name}`;
      const pull = this.pulls.find((row) => row.number === number);
      if (!pull) return json(200, { data: { repository: null }, errors: [{ type: 'NOT_FOUND', message: 'no pull request' }] });
      const scenario = this.scenario(fullName);
      return json(200, {
        data: {
          repository: {
            mergeCommitAllowed: scenario.allowed.merge, rebaseMergeAllowed: scenario.allowed.rebase, squashMergeAllowed: scenario.allowed.squash,
            pullRequest: {
              number: pull.number, url: `https://github.com/${fullName}/pull/${pull.number}`, state: pull.state,
              merged: pull.state === 'MERGED', mergedBy: pull.mergedBy ? { login: pull.mergedBy } : null,
              mergeCommit: pull.mergeCommit ? { oid: pull.mergeCommit.oid, tree: { oid: pull.mergeCommit.tree } } : null,
              headRefOid: pull.headSha, baseRefName: pull.base, baseRef: { target: { oid: scenario.baseSha } },
              mergeable: scenario.mergeable ?? 'MERGEABLE', mergeStateStatus: pull.state === 'MERGED' ? 'UNKNOWN' : scenario.mergeStateStatus,
              reviewDecision: scenario.reviewDecision, isInMergeQueue: false, isMergeQueueEnabled: false,
              timelineItems: { nodes: pull.closedBy ? [{ actor: { login: pull.closedBy } }] : [] },
              commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: scenario.checks.map((check) => ({
                __typename: 'CheckRun', name: check.name, status: check.status, conclusion: check.conclusion,
                detailsUrl: `https://github.com/${fullName}/actions/runs/1${check.jobId ? `/job/${check.jobId}` : ''}`, isRequired: check.required,
                databaseId: check.jobId ?? null, title: null, summary: check.summary ?? null, text: null,
                checkSuite: { app: { slug: check.jobId ? 'github-actions' : 'some-ci' } },
              })) } } } }] },
            },
          },
        },
      });
    }
    return json(404, { message: `the fake has no ${method} ${url.pathname}` });
  }) as typeof fetch;

  /** What the landing branch holds, as the runner pushed it: the spec says so through `pushed`. */
  readonly pushed = new Map<string, string>();
  private headOf(branch: string): string {
    return this.pushed.get(branch) ?? '';
  }
}

// ── the harness ───────────────────────────────────────────────────────────────────────────────────────────────────

async function harness(t: { after(fn: () => Promise<void> | void): void }) {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  const github = new PullRequestGithub();
  const client = new GithubClient(github.fetch);
  const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
  const webhookSecret = `whsec-${randomBytes(12).toString('hex')}`;
  await prisma.githubAppConfig.upsert({
    where: { id: 'github' },
    create: {
      id: 'github', enabled: true, appId: 4243n, slug: 'orbit-pr-fake', clientId: 'Iv1.prfake',
      clientSecretEnc: encryptSecret('client-secret'), privateKeyEnc: encryptSecret(privateKey), webhookSecretEnc: encryptSecret(webhookSecret),
    },
    update: {
      enabled: true, appId: 4243n, slug: 'orbit-pr-fake', clientId: 'Iv1.prfake',
      clientSecretEnc: encryptSecret('client-secret'), privateKeyEnc: encryptSecret(privateKey), webhookSecretEnc: encryptSecret(webhookSecret),
    },
  });
  const config = new GithubAppConfigService(prisma as never, client);
  const grants = new GithubInstallationGrants(config, client);
  const relay = new IntegrationJobRelay(prisma as never, undefined, grants);
  const door = new PullRequestDoorService(prisma as never, config, client, grants);
  const webhooks = new GithubWebhookService(prisma as never, config, grants, door);
  const tasks = new TasksService(prisma as never, {} as never, { publishTaskChanged() {}, publishForUser() {} } as never);
  const promotions = new ProjectPromotionService(prisma as never);

  async function newOwner(label: string): Promise<string> {
    const ownerId = randomUUID();
    await prisma.user.create({ data: { id: ownerId, email: `${label}-${ownerId}@pull-request-landing.invalid`, name: label, passwordHash: 'x' } });
    return ownerId;
  }

  /** A runner and a workspace on it, cloned from GitHub unless `github` is false. */
  async function newWorkspace(ownerId: string, name: string, options: { github: boolean; repoId?: number; installationId?: number }) {
    const runnerId = randomUUID();
    await prisma.runner.create({
      data: {
        id: runnerId, ownerId, name, tokenHash: `hash-${runnerId}`, status: RunnerStatus.ONLINE,
        capabilities: [], capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(),
      },
    });
    const workspaceId = randomUUID();
    const repoId = options.repoId ?? 800_000_000 + Math.floor(Math.random() * 1_000_000);
    const installationId = options.installationId ?? 7_000_000 + Math.floor(Math.random() * 1_000_000);
    const fullName = `owner/${name}`;
    await prisma.workspace.create({
      data: {
        id: workspaceId, ownerId, runnerId, name, enabled: true, repoUrl: `https://github.com/${fullName}.git`, workDir: `/srv/${name}`,
        ...(options.github ? { source: 'GITHUB' as const, githubRepoId: BigInt(repoId), githubInstallationId: BigInt(installationId), cloneState: 'READY' } : {}),
      },
    });
    await prisma.workspaceMachine.create({
      data: { workspaceId, ownerId, runnerId, position: 0, workDir: `/srv/${name}`, cloneState: options.github ? 'READY' : null },
    });
    github.repos.set(repoId, fullName);
    return { runnerId, workspaceId, repoId, installationId, fullName };
  }

  /**
   * A DONE task's landing, queued as design §3's table has it. On a `MAIN` line the task's branch is a candidate: its
   * check comes back clean on main and the owner confirms it, which queues the LAND_PROMOTION into main — the push a
   * protected main refuses. On a `PROJECT_BRANCH` line, a LAND_TASK onto the project's own branch. In a team, `person`
   * is the member who answers for the project.
   */
  async function queuedLanding(ownerId: string, workspace: { runnerId: string; workspaceId: string; fullName: string }, label: string, line: 'MAIN' | 'PROJECT_BRANCH' = 'MAIN', person = ownerId) {
    const projectId = randomUUID();
    await prisma.project.create({ data: { id: projectId, ownerId, title: `The project ${label} lands into`, requestedById: person, responsibleId: person } });
    await prisma.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
    await prisma.projectCodebase.create({
      data: {
        ownerId, projectId, canonicalRepoUrl: `https://github.com/${workspace.fullName}`, upstreamRef: 'refs/heads/main',
        integrationRef: line === 'MAIN' ? 'refs/heads/main' : `refs/heads/project/${projectId}`,
        refAuthority: 'REMOTE', integrationRefSource: 'EXPLICIT', integrationStartedAt: new Date(Date.now() - 60_000),
      },
    });
    const task = await tasks.create(ownerId, {
      title: label, projectId, completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0,
    } as never, { type: 'USER', id: person });
    const done = await sql.query(
      `UPDATE "task" SET "status" = 'DONE' WHERE "id" = $1::uuid AND "status" IN ('OPEN', 'IN_PROGRESS')`, [task.id]);
    assert.equal(done.rowCount, 1);
    // Not off the task id: a v7 id's first characters are its clock, shared by tasks made together.
    const branch = `orbit/work-${randomUUID().slice(0, 8)}`;
    await prisma.session.create({
      data: {
        id: randomUUID(), ownerId, creatorId: person, taskId: task.id, workspaceId: workspace.workspaceId,
        assignedRunnerId: workspace.runnerId, title: `ran ${label}`, prompt: 'do the work', branch,
        isolationStatus: 'worktree', turnState: null, baseSha: SHA(`base-${label}`), startsTaskWork: true,
        worktreeBranch: branch, worktreeDirty: false,
        changedFiles: WORK_REPORTED as never, createdAt: new Date(Date.now() - 2 * 86_400_000), finishedAt: new Date(Date.now() - 2 * 86_400_000),
      },
    });
    const queued = await prisma.$transaction((tx) => enqueueForDoneTask(tx, ownerId, task.id));
    if (line === 'PROJECT_BRANCH') {
      assert.ok(queued.enqueued, `no landing was queued: ${JSON.stringify(queued)}`);
      const landTask = await prisma.projectIntegrationJob.findFirstOrThrow({
        where: { taskId: task.id, kind: 'LAND_TASK' }, select: { id: true, landingId: true },
      });
      return { projectId, taskId: task.id, jobId: landTask.id, landingId: landTask.landingId as string };
    }
    assert.ok(queued.enqueued && queued.kind === 'PROMOTION', `no candidate was queued: ${JSON.stringify(queued)}`);
    // The candidate's check, by a runner process that lands nothing yet: clean on main, so the owner is asked.
    const handed = await relay.dispatch({
      runnerId: workspace.runnerId, leaseOwner: randomUUID(), draining: false, capabilities: [INTEGRATION_JOB_CLAIM],
    });
    const check = handed.find((command) => command.kind === 'CHECK_PROMOTION');
    assert.ok(check, `the candidate's check was not handed out: ${JSON.stringify(handed.map((command) => command.kind))}`);
    const checked = await applyIntegrationJobResult(prisma as never, {
      jobId: check.jobId, runnerId: workspace.runnerId, ownerId,
      body: {
        claimGeneration: check.claimGeneration, leaseOwner: check.leaseOwner, state: 'READY', phase: 'CHECK',
        sourceSha: WORK_TIP, targetShaBefore: UPSTREAM_TIP, upstreamSha: UPSTREAM_TIP, testedSha: SHA(`tested-${label}`),
        testedTreeSha: SHA(`tested-tree-${label}`), aheadOfUpstream: 1, filesChanged: 1, checks: [GREEN_CHECK],
      },
    });
    assert.ok(checked.answer.accepted, `the check was refused: ${JSON.stringify(checked.answer)}`);
    await promotions.confirm({ userId: ownerId, actorId: person }, projectId, queued.promotionId, WORK_TIP);
    const landPromotion = await prisma.projectIntegrationJob.findFirstOrThrow({
      where: { promotionId: queued.promotionId, kind: 'LAND_PROMOTION' }, select: { id: true, landingId: true },
    });
    return { projectId, taskId: task.id, jobId: landPromotion.id, landingId: landPromotion.landingId as string };
  }

  /** One heartbeat of a runner process, with or without the pull request capability. */
  async function beat(runnerId: string, pullRequests: boolean): Promise<IntegrationJobCommand[]> {
    return relay.dispatch({
      runnerId, leaseOwner: randomUUID(), draining: false,
      capabilities: [INTEGRATION_JOB_CLAIM, ...(pullRequests ? [INTEGRATION_PULL_REQUEST_CAPABILITY] : [])],
    });
  }

  /** The runner's PULL_REQUEST answer for a claim: it pushed `head` to the landing branch after GitHub refused main. */
  function pullRequestResult(command: IntegrationJobCommand, head: string, tree: string) {
    github.pushed.set((command.landingRef ?? '').replace('refs/heads/', ''), head);
    return {
      claimGeneration: command.claimGeneration, leaseOwner: command.leaseOwner, state: 'PULL_REQUEST' as const, phase: 'PUSH' as const,
      sourceSha: WORK_TIP, targetShaBefore: UPSTREAM_TIP, upstreamSha: UPSTREAM_TIP, testedSha: head, testedTreeSha: tree, landingRefSha: head,
      pushRefusal: 'GH006: Protected branch update failed for refs/heads/main. Changes must be made through a pull request.',
      // An upstream that has not moved since the check reproduces the tree that passed and runs nothing again (M5).
      checks: [],
    };
  }

  const job = (jobId: string) => prisma.projectIntegrationJob.findUniqueOrThrow({ where: { id: jobId } });

  /** A door with the owner's devices and the sessions service faked: what it told the owner, and asked of sessions. */
  function doorWith(fakes: { push?: unknown; sessions?: unknown; landingCandidates?: LandingCandidateService; leader?: { leads(): boolean }; holdLine?: LandingHoldLineService }): PullRequestDoorService {
    return new PullRequestDoorService(
      prisma as never, config, client, grants, promotions, undefined, undefined, fakes.push as never, undefined, fakes.leader as never, fakes.sessions as never,
      fakes.landingCandidates, fakes.holdLine,
    );
  }

  return { prisma, sql, github, client, grants, relay, door, doorWith, promotions, webhooks, webhookSecret, tasks, newOwner, newWorkspace, queuedLanding, beat, pullRequestResult, job };
}

const GRANTED = { contents: 'write', metadata: 'read', pull_requests: 'write', checks: 'read', statuses: 'read', actions: 'read', workflows: 'write' };

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof IntegrationJobRefused) return error.refusal;
    throw error;
  }
  return 'ACCEPTED';
}

test('§3: how a landing reaches main is decided at the hand-out and recorded on the job', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('modes');

  // A runner without the capability is handed today's command, and nothing is recorded.
  const old = await h.newWorkspace(ownerId, 'old-runner', { github: true });
  h.github.granted.set(old.installationId, GRANTED);
  const plain = await h.queuedLanding(ownerId, old, 'an old runner lands as before');
  const [legacy] = await h.beat(old.runnerId, false);
  assert.equal(legacy?.jobId, plain.jobId);
  assert.equal(legacy.landVia, undefined);
  assert.equal(legacy.landingRef, undefined);
  assert.equal((await h.job(plain.jobId)).landVia, null);

  // The capability, and an installation that has not accepted the new permissions (§3 rule 3): PUSH.
  const pending = await h.newWorkspace(ownerId, 'pending-installation', { github: true });
  const waiting = await h.queuedLanding(ownerId, pending, 'the installation has not accepted yet');
  const [pushed] = await h.beat(pending.runnerId, true);
  assert.equal(pushed?.landVia, 'PUSH');
  assert.equal(pushed.landingRef, undefined);
  assert.equal((await h.job(waiting.jobId)).landVia, 'PUSH');

  // An Orbit branch (rule 1): PUSH, whatever the installation granted.
  const lined = await h.newWorkspace(ownerId, 'project-line', { github: true });
  h.github.granted.set(lined.installationId, GRANTED);
  await h.queuedLanding(ownerId, lined, 'a task onto its project branch', 'PROJECT_BRANCH');
  const [onLine] = await h.beat(lined.runnerId, true);
  assert.equal(onLine?.landVia, 'PUSH');
  assert.match(onLine.targetRef, /^refs\/heads\/project\//);

  // A workspace not cloned from GitHub (rule 2): PUSH.
  const local = await h.newWorkspace(ownerId, 'not-from-github', { github: false });
  await h.queuedLanding(ownerId, local, 'a machine checkout');
  const [machine] = await h.beat(local.runnerId, true);
  assert.equal(machine?.landVia, 'PUSH');

  // A GitHub workspace whose installation granted them (rule 5): PULL_REQUEST, named after the landing session.
  const cloud = await h.newWorkspace(ownerId, 'orbit-cloud', { github: true });
  h.github.granted.set(cloud.installationId, GRANTED);
  const landing = await h.queuedLanding(ownerId, cloud, 'a protected main');
  const [command] = await h.beat(cloud.runnerId, true);
  const landingSession = await h.prisma.projectLanding.findUniqueOrThrow({ where: { id: landing.landingId } });
  assert.equal(command?.landVia, 'PULL_REQUEST');
  assert.equal(command.landingRef, `refs/heads/orbit/land/${landingSession.sessionId}`);
  assert.equal(command.pullRequestOpen, undefined);
  const recorded = await h.job(landing.jobId);
  assert.equal(recorded.landVia, 'PULL_REQUEST');
  assert.equal(recorded.landingRef, command.landingRef);

  // A subject whose pull request is open finishes through it (§3): the next attempt is handed the landing branch's
  // head for its lease and told to push only the landing branch — even once the installation's grant no longer reads.
  const reopened = await h.newWorkspace(ownerId, 'open-pull-request', { github: true });
  const again = await h.queuedLanding(ownerId, reopened, 'its pull request is already open');
  const subject = await h.prisma.projectLanding.findUniqueOrThrow({ where: { id: again.landingId } });
  const openHead = SHA('the head Orbit pushed before');
  await h.prisma.githubPullRequest.create({
    data: {
      ownerId, workspaceId: reopened.workspaceId, githubRepoId: BigInt(reopened.repoId), installationId: BigInt(reopened.installationId),
      landingId: subject.id, baseRef: 'refs/heads/main', headRef: `refs/heads/orbit/land/${subject.sessionId}`, state: 'OPEN',
      number: 77, url: `https://github.com/${reopened.fullName}/pull/77`, headSha: openHead, baseSha: SHA('old base'),
    },
  });
  const [finishing] = await h.beat(reopened.runnerId, true);
  assert.equal(finishing?.landVia, 'PULL_REQUEST');
  assert.equal(finishing.pullRequestOpen, true);
  assert.equal(finishing.landingRefSha, openHead);
  assert.equal(finishing.landingRef, `refs/heads/orbit/land/${subject.sessionId}`);
});

test('J-T14, the door and J-T15: a protected main lands through a pull request', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('lands');
  const cloud = await h.newWorkspace(ownerId, 'protected-main', { github: true });
  h.github.granted.set(cloud.installationId, GRANTED);
  const landing = await h.queuedLanding(ownerId, cloud, 'Add the release notes page');
  const [command] = await h.beat(cloud.runnerId, true);
  assert.equal(command?.landVia, 'PULL_REQUEST');
  const head = SHA('tested-head');
  const tree = SHA('tested-tree');

  // J-T14.
  const answered = await applyIntegrationJobResult(h.prisma as never, {
    jobId: command.jobId, runnerId: cloud.runnerId, ownerId, body: h.pullRequestResult(command, head, tree),
  });
  assert.equal(answered.answer.state, 'PULL_REQUEST');
  assert.equal(answered.after?.pullRequestIds?.length, 1);
  const waitingJob = await h.job(command.jobId);
  assert.equal(waitingJob.state, 'PULL_REQUEST');
  assert.equal(waitingJob.claimLeaseOwner, null, 'no runner holds a landing that waits on GitHub');
  assert.equal(waitingJob.testedSha, head);
  assert.equal(waitingJob.finishedAt, null);
  let pr = await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: waitingJob.pullRequestId! } });
  assert.equal(pr.state, 'OPENING');
  assert.equal(pr.headSha, head);
  assert.equal(pr.testedTreeSha, tree);
  assert.equal(pr.headRef, command.landingRef);
  assert.equal(pr.baseRef, 'refs/heads/main');
  assert.equal(pr.workspaceId, cloud.workspaceId);
  assert.match(String((pr.refusal as { message?: string }).message), /GH006/);
  const pushedEvent = await h.prisma.projectIntegrationJobEvent.findFirst({ where: { jobId: command.jobId, kind: 'PULL_REQUEST' } });
  assert.equal(pushedEvent?.text, `Pushed ${head.slice(0, 7)} for a pull request`);

  // No runner holds it: its late report is a stop signal.
  assert.equal(await refusal(receiveIntegrationJobProgress(h.prisma as never, cloud.runnerId, command.jobId, {
    claimGeneration: command.claimGeneration, leaseOwner: command.leaseOwner, phase: 'VERIFY',
  }, ownerId)), 'STALE_CLAIM');
  // It is in flight: never timed out, waiting for checks, and the task's branch queues no second landing meanwhile.
  const [inFlight] = await readInFlightJobs(h.prisma as never, landing.projectId, command.jobId);
  assert.equal(inFlight?.state, 'PULL_REQUEST');
  assert.equal(inFlight.timedOut, false);
  assert.equal(inFlight.blockingReason?.code, 'WAITING_FOR_CHECKS');
  const again = await h.prisma.$transaction((tx) => enqueueForDoneTask(tx, ownerId, landing.taskId));
  assert.equal(again.enqueued, false, 'one landing in flight for the task\'s branch, a pull request included');

  // The door opens it as the App; GitHub's required checks run: it waits.
  h.github.scenario(cloud.fullName).mergeStateStatus = 'BLOCKED';
  h.github.scenario(cloud.fullName).checks = [
    { name: 'ci / unit', required: true, status: 'IN_PROGRESS', conclusion: null },
    { name: 'ci / lint', required: true, status: 'COMPLETED', conclusion: 'SUCCESS' },
    { name: 'labeler', required: false, status: 'COMPLETED', conclusion: 'FAILURE' },
  ];
  await h.door.advance(answered.after!.pullRequestIds!);
  const opened = h.github.calls.find((call) => call.method === 'POST' && call.path === `/repos/${cloud.fullName}/pulls`);
  assert.ok(opened, 'the pull request was opened');
  assert.equal((opened.body as { head: string }).head, command.landingRef!.replace('refs/heads/', ''));
  assert.equal((opened.body as { base: string }).base, 'main');
  assert.equal((opened.body as { title: string }).title, 'Add the release notes page');
  assert.match((opened.body as { body: string }).body, /Orbit updates this branch/);
  pr = await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: pr.id } });
  assert.equal(pr.state, 'OPEN');
  assert.equal(pr.number, h.github.pulls[0]!.number);
  assert.equal(pr.condition, 'CHECKS_PENDING');
  assert.ok(!h.github.calls.some((call) => call.method === 'PUT'), 'nothing was merged while the required checks ran');
  const [checking] = await readInFlightJobs(h.prisma as never, landing.projectId, command.jobId);
  assert.equal(checking?.pullRequest?.number, pr.number);
  assert.deepEqual(checking.pullRequest?.checks, { passed: 1, required: 2, failed: [] });
  // The landing's own view, which a client opens from the landing card, carries the pull request and its checks (§8).
  const landingSession = await h.prisma.projectLanding.findUniqueOrThrow({ where: { id: landing.landingId } });
  const view = await readLandingView(h.prisma as never, ownerId, landingSession.sessionId);
  assert.ok(view, 'the landing has its view');
  assert.equal(view.pullRequest?.number, pr.number);
  assert.equal(view.pullRequest?.state, 'OPEN');
  assert.equal(view.pullRequest?.condition, 'CHECKS_PENDING');
  assert.deepEqual(view.pullRequest?.checks, { passed: 1, required: 2, failed: [] });
  assert.match(String(view.pullRequest?.refusal?.message), /GH006/);

  // A review is required: it waits for it.
  h.github.scenario(cloud.fullName).checks = [
    { name: 'ci / unit', required: true, status: 'COMPLETED', conclusion: 'SUCCESS' },
    { name: 'ci / lint', required: true, status: 'COMPLETED', conclusion: 'SUCCESS' },
  ];
  h.github.scenario(cloud.fullName).reviewDecision = 'REVIEW_REQUIRED';
  await h.door.reread(pr.id);
  pr = await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: pr.id } });
  assert.equal(pr.condition, 'REVIEW_REQUIRED');
  const [reviewing] = await readInFlightJobs(h.prisma as never, landing.projectId, command.jobId);
  assert.equal(reviewing?.blockingReason?.code, 'WAITING_FOR_REVIEW');
  assert.ok(!h.github.calls.some((call) => call.method === 'PUT'), 'nothing was merged while a review was required');

  // Approved and clean, on the base the head was built on: merged with sha = the pushed head, by rebase (a task).
  h.github.scenario(cloud.fullName).reviewDecision = 'APPROVED';
  h.github.scenario(cloud.fullName).mergeStateStatus = 'CLEAN';
  h.github.scenario(cloud.fullName).baseSha = waitingJob.targetShaBefore;
  h.github.scenario(cloud.fullName).mergeTree = () => tree;
  await h.door.reread(pr.id);
  const merge = h.github.calls.find((call) => call.method === 'PUT');
  assert.deepEqual(merge?.body, { sha: head, merge_method: 'rebase' });

  // J-T15: GitHub's merged answer lands the job.
  const landed = await h.job(command.jobId);
  assert.equal(landed.state, 'LANDED');
  assert.equal(landed.landedSha, h.github.pulls[0]!.mergeCommit!.oid);
  assert.equal(landed.landedTreeSha, tree);
  assert.ok(landed.finishedAt);
  pr = await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: pr.id } });
  assert.equal(pr.state, 'MERGED');
  assert.equal(pr.mergedSha, landed.landedSha);
  assert.equal(pr.mergeMethod, 'rebase');
  const [receipt] = await h.prisma.sessionMergeReceipt.findMany({ where: { id: { in: landed.receiptIds } } });
  assert.equal(receipt?.recordedBy, 'SERVER');
  assert.equal(receipt.result, 'MERGED');
  assert.equal(receipt.targetShaAfter, landed.landedSha);
  assert.equal((receipt.detail as { pullRequest?: { number?: number } }).pullRequest?.number, pr.number);
  assert.deepEqual(h.github.deleted, [command.landingRef!.replace('refs/heads/', '')]);
  const settled = await h.prisma.projectLanding.findUniqueOrThrow({ where: { id: landing.landingId } });
  assert.equal(settled.settledAs, 'LANDED');
  // And the task reads as landed: on main, by the receipt the server wrote.
  const taskRow = (await readTaskIntegrationViews(h.prisma as never, ownerId, landing.projectId, [landing.taskId])).get(landing.taskId);
  assert.ok(taskRow, 'the task has its row');
  assert.equal(taskRow.state, 'ON_UPSTREAM');
  const merged = await h.prisma.projectIntegrationJobEvent.findFirst({ where: { jobId: command.jobId, key: 'pull-request:merged' } });
  assert.match(String(merged?.text), new RegExp(`^Merged pull request #${pr.number}`));
  const [after] = await readInFlightJobs(h.prisma as never, landing.projectId, command.jobId);
  assert.equal(after, undefined, 'a landed job is not in flight');

  // A PULL_REQUEST from an attempt handed out PUSH is refused.
  const pushOnly = await h.newWorkspace(ownerId, 'push-only', { github: true });
  await h.queuedLanding(ownerId, pushOnly, 'handed out PUSH');
  const [plain] = await h.beat(pushOnly.runnerId, true);
  assert.equal(plain?.landVia, 'PUSH');
  assert.equal(await refusal(applyIntegrationJobResult(h.prisma as never, {
    jobId: plain.jobId, runnerId: pushOnly.runnerId, ownerId,
    body: { ...h.pullRequestResult({ ...plain, landingRef: 'refs/heads/orbit/land/x' }, SHA('x'), SHA('y')) },
  })), 'INVALID_RESULT');
});

test('§4.4: a refused merge method is replaced, and a merge onto a moved main is recorded with its item', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('methods');
  const cloud = await h.newWorkspace(ownerId, 'linear-history', { github: true });
  h.github.granted.set(cloud.installationId, GRANTED);
  const landing = await h.queuedLanding(ownerId, cloud, 'Fix the flaky export');
  const [command] = await h.beat(cloud.runnerId, true);
  const head = SHA('mismatch-head');
  const tested = SHA('mismatch-tested-tree');
  const answered = await applyIntegrationJobResult(h.prisma as never, {
    jobId: command.jobId, runnerId: cloud.runnerId, ownerId, body: h.pullRequestResult(command, head, tested),
  });
  const scenario = h.github.scenario(cloud.fullName);
  scenario.mergeStateStatus = 'CLEAN';
  scenario.baseSha = (await h.job(command.jobId)).targetShaBefore;
  // The repository's settings refuse rebase merges: the door takes the next method it allows.
  scenario.refuses = ['rebase'];
  // And main moved in the second between Orbit's read and GitHub's merge: the merge's tree is not the tested tree.
  const moved = SHA('the tree main moved to');
  scenario.mergeTree = () => moved;
  await h.door.advance(answered.after!.pullRequestIds!);
  const merges = h.github.calls.filter((call) => call.method === 'PUT').map((call) => (call.body as { merge_method: string }).merge_method);
  assert.deepEqual(merges, ['rebase', 'merge']);
  const landed = await h.job(command.jobId);
  assert.equal(landed.state, 'LANDED', 'the work is on main: the job is LANDED with the real tree');
  assert.equal(landed.landedTreeSha, moved);
  assert.equal(landed.testedTreeSha, tested);
  const pr = await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: landed.pullRequestId! } });
  assert.equal(pr.mergeMethod, 'merge');
  const item = await h.prisma.projectOpenItem.findFirst({ where: { projectId: landing.projectId, integrationJobId: command.jobId } });
  assert.equal(item?.kind, 'INTEGRATION_ERROR');
  assert.equal(item.state, 'OPEN');
  assert.match(item.title, /Run the project's check on main/);
  assert.equal((item.payload as { errorCode?: string }).errorCode, 'LANDED_TREE_MISMATCH');
});

test('J-T18: a stop on a waiting landing ends it, and the door merges no pull request nobody waits on', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('stopped');
  const cloud = await h.newWorkspace(ownerId, 'stopped-landing', { github: true });
  h.github.granted.set(cloud.installationId, GRANTED);
  const landing = await h.queuedLanding(ownerId, cloud, 'Reworked after review');
  const [command] = await h.beat(cloud.runnerId, true);
  const answered = await applyIntegrationJobResult(h.prisma as never, {
    jobId: command.jobId, runnerId: cloud.runnerId, ownerId, body: h.pullRequestResult(command, SHA('stop-head'), SHA('stop-tree')),
  });
  h.github.scenario(cloud.fullName).mergeStateStatus = 'BLOCKED';
  await h.door.advance(answered.after!.pullRequestIds!);
  const stopped = await h.prisma.$transaction((tx) => stopInFlightJob(tx, {
    projectId: landing.projectId, jobId: command.jobId, now: new Date(), cause: 'TASK_REOPEN',
  }));
  assert.equal(stopped.outcome, 'CANCELLED');
  assert.equal((await h.job(command.jobId)).state, 'CANCELLED');
  const pr = await h.prisma.githubPullRequest.findFirstOrThrow({ where: { landingId: { not: null }, headSha: SHA('stop-head') } });
  assert.equal(pr.state, 'OPEN', 'the pull request stays open for the next attempt');
  // GitHub would merge it now; nobody waits on it, so the door does not.
  h.github.scenario(cloud.fullName).mergeStateStatus = 'CLEAN';
  h.github.scenario(cloud.fullName).baseSha = pr.baseSha;
  await h.door.reread(pr.id);
  assert.ok(!h.github.calls.some((call) => call.method === 'PUT'));
});

test('§4.6: a session\'s Merge lands through its pull request', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('session');
  const cloud = await h.newWorkspace(ownerId, 'session-merge', { github: true });
  h.github.granted.set(cloud.installationId, GRANTED);
  const sessionId = randomUUID();
  await h.prisma.session.create({
    data: {
      id: sessionId, ownerId, creatorId: ownerId, workspaceId: cloud.workspaceId, assignedRunnerId: cloud.runnerId,
      title: 'Tidy the settings page', prompt: 'tidy it', branch: `orbit/tidy-${sessionId.slice(0, 6)}`, isolationStatus: 'worktree',
      turnState: null, finishedAt: new Date(Date.now() - 60_000),
      mergeStatus: 'pending', mergeOperationId: randomUUID(), mergeTarget: 'main',
    },
  });

  // The command is handed the session's landing branch, for a runner that declared the capability.
  const [withMode] = await h.door.withMergeLanding([{
    sessionId, operationId: randomUUID(), leaseOwner: 'x', branch: 'orbit/tidy', workDir: '/srv/session-merge', targetBranch: 'main',
  }], true);
  assert.equal(withMode?.landVia, 'PULL_REQUEST');
  assert.equal(withMode.landingRef, `refs/heads/orbit/land/${sessionId}`);
  const [withoutMode] = await h.door.withMergeLanding([{
    sessionId, operationId: randomUUID(), leaseOwner: 'x', branch: 'orbit/tidy', workDir: '/srv/session-merge', targetBranch: 'main',
  }], false);
  assert.equal(withoutMode?.landVia, undefined, 'a runner without the capability is handed today\'s command');
  void SESSION_MERGE_PULL_REQUEST_CAPABILITY;

  // The runner's `pull_request` result leaves the Merge waiting: the merge result's own write, under the session lock.
  const head = SHA('session-head');
  const base = SHA('session-base');
  h.github.pushed.set(`orbit/land/${sessionId}`, head);
  const current = { ownerId, taskId: null, mergeCheckpointId: null, mergeRecoveryAction: null };
  const dto = {
    operationId: randomUUID(), leaseOwner: 'x', status: 'pull_request' as const, sourceSha: SHA('session-source'),
    pushedSha: head, rebaseBaseSha: base, targetBranch: 'main',
    pushRefusal: 'GH013: Repository rule violations found for refs/heads/main. Changes must be made through a pull request.',
  };
  const within = <T>(write: (tx: never) => Promise<T>) => h.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "session" WHERE id = ${sessionId}::uuid FOR UPDATE`;
    return write(tx as never);
  });
  // A result that names no claim, or no pushed commit, is refused and writes nothing.
  await assert.rejects(within((tx) => recordSessionMergePullRequest(tx, { sessionId, current, dto, modern: false })),
    (error: { getStatus?: () => number }) => error.getStatus?.() === 400);
  await assert.rejects(within((tx) => recordSessionMergePullRequest(tx, { sessionId, current, dto: { ...dto, pushedSha: 'nope' }, modern: true })),
    (error: { getStatus?: () => number }) => error.getStatus?.() === 400);
  const prId = await within((tx) => recordSessionMergePullRequest(tx, { sessionId, current, dto, modern: true }));
  const waiting = await h.prisma.session.findUniqueOrThrow({ where: { id: sessionId } });
  assert.equal(waiting.mergeStatus, 'pull_request');
  assert.equal(waiting.mergePullRequestId, prId);
  const pr = await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: prId } });
  assert.equal(pr.state, 'OPENING');
  assert.equal(pr.headRef, `refs/heads/orbit/land/${sessionId}`);
  assert.equal(pr.baseRef, 'refs/heads/main');
  assert.equal(pr.headSha, head);
  assert.equal(pr.sourceSha, SHA('session-source'));
  assert.match(String((pr.refusal as { message?: string }).message), /GH013/);
  assert.equal(await h.prisma.sessionMergeReceipt.count({ where: { sessionId } }), 0, 'nothing has landed yet');
  // A second report (Merge pressed again) updates the same pull request with the new head.
  const head2 = SHA('session-head-2');
  h.github.pushed.set(`orbit/land/${sessionId}`, head2);
  await h.prisma.session.update({ where: { id: sessionId }, data: { mergeStatus: 'pending' } });
  assert.equal(await within((tx) => recordSessionMergePullRequest(tx, {
    sessionId, current, dto: { ...dto, pushedSha: head2 }, modern: true,
  })), prId);
  assert.equal((await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: prId } })).headSha, head2);
  const scenario = h.github.scenario(cloud.fullName);
  scenario.mergeStateStatus = 'CLEAN';
  scenario.baseSha = base;
  scenario.mergeTree = () => SHA('session-tree');
  await h.door.advance([prId]);
  const opened = h.github.calls.find((call) => call.method === 'POST' && call.path === `/repos/${cloud.fullName}/pulls`);
  assert.equal((opened?.body as { title?: string })?.title, 'Tidy the settings page');
  const session = await h.prisma.session.findUniqueOrThrow({ where: { id: sessionId } });
  assert.equal(session.mergeStatus, 'merged');
  assert.equal(session.branchMerged, true);
  const pull = h.github.pulls.find((row) => row.head === `orbit/land/${sessionId}`)!;
  const receipt = await h.prisma.sessionMergeReceipt.findFirstOrThrow({ where: { sessionId } });
  assert.equal(receipt.recordedBy, 'SERVER');
  assert.equal(receipt.result, 'MERGED');
  assert.equal(receipt.targetShaAfter, pull.mergeCommit!.oid);
  assert.equal(receipt.sourceSha, SHA('session-source'));
  assert.equal((await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: prId } })).state, 'MERGED');
  // A merge PUT carried the head Orbit pushed last.
  assert.deepEqual(h.github.calls.find((call) => call.method === 'PUT')?.body, { sha: head2, merge_method: 'rebase' });
});

test('§4.7: the webhook is checked, de-duplicated and read again; the re-read keeps its cadence', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('webhook');
  const cloud = await h.newWorkspace(ownerId, 'webhook-repo', { github: true });
  h.github.granted.set(cloud.installationId, GRANTED);
  await h.queuedLanding(ownerId, cloud, 'Webhook landing');
  const [command] = await h.beat(cloud.runnerId, true);
  const answered = await applyIntegrationJobResult(h.prisma as never, {
    jobId: command.jobId, runnerId: cloud.runnerId, ownerId, body: h.pullRequestResult(command, SHA('hook-head'), SHA('hook-tree')),
  });
  h.github.scenario(cloud.fullName).mergeStateStatus = 'BLOCKED';
  await h.door.advance(answered.after!.pullRequestIds!);
  const pr = await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: answered.after!.pullRequestIds![0] } });

  const sign = (body: Buffer, secret = h.webhookSecret) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  const delivery = (payload: unknown) => Buffer.from(JSON.stringify(payload));
  const body = delivery({ action: 'completed', installation: { id: cloud.installationId }, repository: { id: cloud.repoId },
    check_suite: { head_sha: SHA('hook-head'), pull_requests: [{ number: pr.number }] } });
  const id = `delivery-${randomUUID()}`;
  // A signature that is not the saved secret's is refused, and nothing is stored.
  await assert.rejects(h.webhooks.receive({ deliveryId: id, event: 'check_suite', signature: sign(body, 'not-the-secret'), rawBody: body }),
    (error: { getStatus?: () => number }) => error.getStatus?.() === 401);
  assert.equal(await h.prisma.githubWebhookDelivery.count({ where: { id } }), 0);
  // Signed: stored, and about this pull request.
  const first = await h.webhooks.receive({ deliveryId: id, event: 'check_suite', signature: sign(body), rawBody: body });
  assert.deepEqual(first, { outcome: 'ACCEPTED', reread: [pr.id] });
  // GitHub's redelivery of the same id is a no-op.
  const second = await h.webhooks.receive({ deliveryId: id, event: 'check_suite', signature: sign(body), rawBody: body });
  assert.deepEqual(second, { outcome: 'DUPLICATE', reread: [] });
  // A repository no workspace was cloned from is dropped.
  const stranger = delivery({ action: 'opened', installation: { id: 1 }, repository: { id: 1 }, pull_request: { number: 1 } });
  const dropped = await h.webhooks.receive({ deliveryId: `delivery-${randomUUID()}`, event: 'pull_request', signature: sign(stranger), rawBody: stranger });
  assert.deepEqual(dropped, { outcome: 'DROPPED', reread: [] });
  // After the 202, the delivery's pull request is read again from GitHub, and the delivery marked applied.
  const reads = () => h.github.calls.filter((call) => call.path === '/graphql').length;
  const before = reads();
  await h.webhooks.applyAfterResponse(id, first.reread);
  assert.equal(reads(), before + 1);
  assert.ok((await h.prisma.githubWebhookDelivery.findUniqueOrThrow({ where: { id } })).appliedAt);

  // The re-read: with deliveries arriving it reads a pull request unread for ten minutes, not one read five minutes ago.
  const now = new Date();
  await h.prisma.githubPullRequest.update({ where: { id: pr.id }, data: { observedAt: new Date(now.getTime() - 5 * 60_000) } });
  await h.prisma.githubWebhookDelivery.update({ where: { id }, data: { receivedAt: new Date(now.getTime() - 60_000) } });
  const busy = reads();
  await h.door.tick(now);
  assert.equal(reads(), busy, `read before ${REREAD_WITH_DELIVERIES_MS / 60_000} minutes while deliveries arrive`);
  await h.door.tick(new Date(now.getTime() + REREAD_WITH_DELIVERIES_MS));
  assert.equal(reads(), busy + 1);
  // With no delivery in the last hour, every minute.
  await h.prisma.githubWebhookDelivery.updateMany({ data: { receivedAt: new Date(now.getTime() - 2 * 3_600_000) } });
  await h.prisma.githubPullRequest.update({ where: { id: pr.id }, data: { observedAt: new Date(now.getTime() - REREAD_WITHOUT_DELIVERIES_MS - 1000) } });
  const quiet = reads();
  await h.door.tick(now);
  assert.equal(reads(), quiet + 1);
});

// ── Push as me (docs/design/protected-branch-landing.md §3 rule 4, §5) ─────────────────────────────────────────────
//
//   (10) §3 rule 4 at the hand-out: PUSH_AS_ME only for a workspace whose owner chose it, with a live GitHub
//        connection, to a runner that declared push-as-me/v1, on a v2 claim; any one missing lands PULL_REQUEST.
//   (11) §5.2's credential door: refused before the push boundary, for another lease, another path and a landing not
//        handed out PUSH_AS_ME; answered once at the boundary with the owner's token; a second request refused and
//        announced. The LANDED result says pushed as the owner on its receipts, with GitHub's bypassed rules, only
//        when the door answered for that claim.
//   (12) A Push as me push GitHub refused lands through a pull request whose refusal says so, and the workspace keeps
//        the refusal (announced the first time) until a Push as me landing is accepted.
//   (13) A session's Merge: PUSH_AS_ME with the capability and a live connection, its token once per operation, and a
//        refused one's pull request labelled PUSH_AS_ME.
//   (14) The setting: only a workspace cloned from GitHub takes it, PUSH_AS_ME only with a live connection, only from
//        the owner signed in, and the read carries the landing block.
//   (17) A project's landing attempt (LAND_CANDIDATE) through the same door, under (11)'s conditions, with its receipt,
//        its fallback and the token's retirement; the candidate's PREPARE_CANDIDATE and LANDING_STEP_SHELL are refused.
//   (18) A push Orbit had no token for is Orbit's refusal and not GitHub's: the pull request keeps the words, the
//        workspace keeps nothing and nobody is told, for a landing and for a session's Merge; a token that was answered
//        is retired all the same. REQUIRE_GITHUB_PR lands a pull request whatever the workspace chose.
//   (19) A project with no coordinator lands under the session that prepared the candidate, and once that session is
//        purged the project's own workspace names it. A candidate of commits alone writes no receipt: its timeline says
//        who it was pushed as and past which rules.
//   (20) Abandoning a landing whose runner died after its push boundary retires the token and settles the candidate; the
//        next landing on the line finds the push (J12), and each door's list of moved commits names the candidate.

const OWNER_TOKEN = `ghu_${'o'.repeat(36)}`;

async function connectGithub(h: Awaited<ReturnType<typeof harness>>, ownerId: string, options: { live: boolean } = { live: true }) {
  const at = options.live ? Date.now() + 8 * 3_600_000 : Date.now() - 1_000;
  await h.prisma.githubConnection.create({
    data: {
      ownerId, githubUserId: BigInt(90_000_000 + Math.floor(Math.random() * 9_000_000)), login: 'owner-login',
      accessTokenEnc: encryptSecret(OWNER_TOKEN), refreshTokenEnc: encryptSecret(`ghr_${'r'.repeat(36)}`),
      accessExpiresAt: new Date(at), refreshExpiresAt: new Date(options.live ? Date.now() + 180 * 86_400_000 : Date.now() - 1_000),
    },
  });
}

/** One heartbeat of a v2 runner process, with or without push-as-me/v1. */
function beatV2(h: Awaited<ReturnType<typeof harness>>, runnerId: string, pushAsMe: boolean): Promise<IntegrationJobCommand[]> {
  return h.relay.dispatch({
    runnerId, leaseOwner: randomUUID(), draining: false,
    capabilities: [INTEGRATION_JOB_CLAIM, INTEGRATION_PROGRESS_V2, INTEGRATION_PULL_REQUEST_CAPABILITY, ...(pushAsMe ? [PUSH_AS_ME_CAPABILITY] : [])],
  });
}

function pushAsMeDoor(h: Awaited<ReturnType<typeof harness>>, fullName: string) {
  const config = new GithubAppConfigService(h.prisma as never, h.client);
  const connections = new GithubConnectionService(h.prisma as never, config, h.client);
  const alerts: Array<{ ownerId: string; personId: string; title: string; message: string }> = [];
  const push = { notifyOwner: async (ownerId: string, input: { title: string; message: string }, personId: string) => { alerts.push({ ownerId, personId, ...input }); return { delivered: true, devices: 1 }; } };
  // The owner's sight of the repository is GitHub's answer to the owner's token; the fake answers it by name.
  const workspaces = { repositoryFullName: async () => fullName };
  return { service: new PushAsMeService(h.prisma as never, workspaces as never, connections, push as never), alerts };
}

/** The one RESULT fact on a job's timeline. */
async function resultFact(h: Awaited<ReturnType<typeof harness>>, jobId: string): Promise<Record<string, unknown>> {
  const facts = await h.prisma.projectIntegrationJobEvent.findMany({ where: { jobId, kind: 'RESULT' } });
  assert.equal(facts.length, 1, `${facts.length} RESULT facts on job ${jobId}`);
  return facts[0]!.data as Record<string, unknown>;
}

async function refusedWith(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    const response = (error as { getResponse?: () => unknown }).getResponse?.() as { code?: string; message?: string } | string | undefined;
    if (response && typeof response === 'object') return `${response.code}: ${response.message}`;
    return String((error as Error).message);
  }
  return 'ANSWERED';
}

test('(10) §3 rule 4: Push as me is handed out only where it can be carried', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('push-as-me-modes');
  await connectGithub(h, ownerId);
  const chosen = await h.newWorkspace(ownerId, 'chose-push-as-me', { github: true });
  h.github.granted.set(chosen.installationId, GRANTED);
  await h.prisma.workspace.update({ where: { id: chosen.workspaceId }, data: { landingMode: 'PUSH_AS_ME' } });

  // A runner without push-as-me/v1: a pull request landing, as the default.
  const first = await h.queuedLanding(ownerId, chosen, 'no capability');
  const [withoutCapability] = await beatV2(h, chosen.runnerId, false);
  assert.equal(withoutCapability?.jobId, first.jobId);
  assert.equal(withoutCapability.landVia, 'PULL_REQUEST');
  await h.prisma.projectIntegrationJob.update({ where: { id: first.jobId }, data: { state: 'CANCELLED', finishedAt: new Date() } });

  // A legacy claim (no v2 push boundary to gate the token on): PULL_REQUEST.
  const second = await h.queuedLanding(ownerId, chosen, 'a legacy claim');
  const [legacy] = await h.relay.dispatch({
    runnerId: chosen.runnerId, leaseOwner: randomUUID(), draining: false,
    capabilities: [INTEGRATION_JOB_CLAIM, INTEGRATION_PULL_REQUEST_CAPABILITY, PUSH_AS_ME_CAPABILITY],
  });
  assert.equal(legacy?.jobId, second.jobId);
  assert.equal(legacy.landVia, 'PULL_REQUEST');
  await h.prisma.projectIntegrationJob.update({ where: { id: second.jobId }, data: { state: 'CANCELLED', finishedAt: new Date() } });

  // Everything holds: PUSH_AS_ME, with the landing branch to fall back to, recorded on the job.
  const third = await h.queuedLanding(ownerId, chosen, 'push as me');
  const [asMe] = await beatV2(h, chosen.runnerId, true);
  assert.equal(asMe?.jobId, third.jobId);
  assert.equal(asMe.landVia, 'PUSH_AS_ME');
  assert.match(asMe.landingRef ?? '', /^refs\/heads\/orbit\/land\//);
  assert.equal((await h.job(third.jobId)).landVia, 'PUSH_AS_ME');
  assert.equal(asMe.reportBeforePush, true);

  // The owner's connection is no longer one GitHub takes: PULL_REQUEST.
  const other = await h.newOwner('push-as-me-disconnected');
  await connectGithub(h, other, { live: false });
  const stale = await h.newWorkspace(other, 'stale-connection', { github: true });
  h.github.granted.set(stale.installationId, GRANTED);
  await h.prisma.workspace.update({ where: { id: stale.workspaceId }, data: { landingMode: 'PUSH_AS_ME' } });
  await h.queuedLanding(other, stale, 'a spent connection');
  const [spent] = await beatV2(h, stale.runnerId, true);
  assert.equal(spent?.landVia, 'PULL_REQUEST');

  // The setting off: PULL_REQUEST. A new workspace defaults to Push as me (migration 1870), so the
  // default case below names PULL_REQUEST on purpose.
  const off = await h.newWorkspace(ownerId, 'push-as-me-off', { github: true });
  h.github.granted.set(off.installationId, GRANTED);
  await h.prisma.workspace.update({ where: { id: off.workspaceId }, data: { landingMode: 'PULL_REQUEST' } });
  await h.queuedLanding(ownerId, off, 'the default');
  const [byDefault] = await beatV2(h, off.runnerId, true);
  assert.equal(byDefault?.landVia, 'PULL_REQUEST');
});

test('(11) §5.2: the owner\'s token is answered once, at the push boundary, and the landing says it went as the owner', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('push-as-me-door');
  await connectGithub(h, ownerId);
  const ws = await h.newWorkspace(ownerId, 'push-as-me-door', { github: true });
  h.github.granted.set(ws.installationId, GRANTED);
  await h.prisma.workspace.update({ where: { id: ws.workspaceId }, data: { landingMode: 'PUSH_AS_ME', pushAsMeRefusal: { at: new Date().toISOString(), branch: 'main', message: 'an older refusal' } } });
  const landing = await h.queuedLanding(ownerId, ws, 'Land as the owner');
  const [command] = await beatV2(h, ws.runnerId, true);
  assert.equal(command?.landVia, 'PUSH_AS_ME');
  const { service, alerts } = pushAsMeDoor(h, ws.fullName);
  const runner = { id: ws.runnerId, ownerId };
  const ask = (overrides: Record<string, unknown> = {}) => service.ownerCredential(runner, {
    workspaceId: ws.workspaceId, host: 'github.com', path: `${ws.fullName}.git`,
    jobId: command.jobId, claimGeneration: command.claimGeneration, leaseOwner: command.leaseOwner, ...overrides,
  });

  // Before the synchronous PUSH report: refused.
  assert.match(await refusedWith(ask()), /^PUSH_AS_ME_REFUSED: That landing has not reached its push yet/);
  await receiveIntegrationJobProgress(h.prisma as never, ws.runnerId, command.jobId, {
    claimGeneration: command.claimGeneration, leaseOwner: command.leaseOwner, phase: 'PUSH',
    testedSha: SHA('tested-Land as the owner'), testedTreeSha: SHA('tested-tree-Land as the owner'), sourceSha: WORK_TIP, targetShaBefore: UPSTREAM_TIP,
  }, ownerId);
  // Another lease, another repository, another runner, another host: refused, and none of them spends the answer.
  assert.match(await refusedWith(ask({ leaseOwner: randomUUID() })), /^PUSH_AS_ME_REFUSED: This runner does not hold/);
  assert.match(await refusedWith(ask({ claimGeneration: String(BigInt(command.claimGeneration) + 1n) })), /^PUSH_AS_ME_REFUSED: This runner does not hold/);
  assert.match(await refusedWith(ask({ path: 'owner/another-repository' })), /^PUSH_AS_ME_REFUSED: That path is not this workspace's repository/);
  assert.match(await refusedWith(ask({ host: 'gitlab.com' })), /^PUSH_AS_ME_REFUSED/);
  assert.match(await refusedWith(service.ownerCredential({ id: randomUUID(), ownerId }, {
    workspaceId: ws.workspaceId, host: 'github.com', path: ws.fullName,
    jobId: command.jobId, claimGeneration: command.claimGeneration, leaseOwner: command.leaseOwner,
  })), /^WORKSPACE_NOT_FOUND/);
  assert.equal((await h.job(command.jobId)).ownerTokenGeneration, null, 'no refused request spent the answer');

  // At the boundary: the owner's own token, once.
  const answer = await ask();
  assert.equal(answer.password, OWNER_TOKEN);
  assert.ok(Date.parse(answer.expiresAt) > Date.now() + 15 * 60_000);
  assert.equal((await h.job(command.jobId)).ownerTokenGeneration, BigInt(command.claimGeneration));
  // A second request for the same claim: refused, and the owner is told.
  assert.match(await refusedWith(ask()), /^PUSH_AS_ME_ALREADY_ANSWERED/);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]!.title, SECOND_REQUEST_ALERT);

  // GitHub accepted the push, past main's rules: LANDED, and the receipts say it went as the owner.
  const result = await applyIntegrationJobResult(h.prisma as never, {
    jobId: command.jobId, runnerId: ws.runnerId, ownerId,
    body: {
      claimGeneration: command.claimGeneration, leaseOwner: command.leaseOwner, state: 'LANDED', phase: 'VERIFY',
      sourceSha: WORK_TIP, targetShaBefore: UPSTREAM_TIP, upstreamSha: UPSTREAM_TIP,
      testedSha: SHA('tested-Land as the owner'), testedTreeSha: SHA('tested-tree-Land as the owner'), landedSha: SHA('tested-Land as the owner'), landedTreeSha: SHA('tested-tree-Land as the owner'),
      aheadOfUpstream: 1, checks: [],
      pushedAs: 'OWNER', bypassedRules: ['Changes must be made through a pull request.', 'Required status check "check" is expected.'],
    },
  });
  assert.equal(result.answer.state, 'LANDED');
  const receipts = await h.prisma.sessionMergeReceipt.findMany({ where: { ownerId, detail: { path: ['integrationJobId'], equals: command.jobId } } });
  assert.ok(receipts.length > 0, 'the landing wrote its receipts');
  for (const receipt of receipts) {
    const detail = receipt.detail as { pushedAs?: string; bypassedRules?: string[] };
    assert.equal(receipt.recordedBy, 'RUNNER');
    assert.equal(detail.pushedAs, 'OWNER');
    assert.deepEqual(detail.bypassedRules, ['Changes must be made through a pull request.', 'Required status check "check" is expected.']);
  }
  await service.afterJobResult(command.jobId);
  assert.equal((await h.prisma.workspace.findUniqueOrThrow({ where: { id: ws.workspaceId } })).pushAsMeRefusal, null,
    'an accepted Push as me clears the last refusal');
  void landing;

  // A runner's word alone is not enough: a landing whose token was never answered records no owner push.
  const plainWs = await h.newWorkspace(ownerId, 'push-as-me-unasked', { github: true });
  h.github.granted.set(plainWs.installationId, GRANTED);
  await h.prisma.workspace.update({ where: { id: plainWs.workspaceId }, data: { landingMode: 'PUSH_AS_ME' } });
  await h.queuedLanding(ownerId, plainWs, 'Never asked for the token');
  const [unasked] = await beatV2(h, plainWs.runnerId, true);
  await applyIntegrationJobResult(h.prisma as never, {
    jobId: unasked!.jobId, runnerId: plainWs.runnerId, ownerId,
    body: {
      claimGeneration: unasked!.claimGeneration, leaseOwner: unasked!.leaseOwner, state: 'LANDED', phase: 'VERIFY',
      sourceSha: WORK_TIP, targetShaBefore: UPSTREAM_TIP, upstreamSha: UPSTREAM_TIP,
      testedSha: SHA('tested-Never asked for the token'), testedTreeSha: SHA('tested-tree-Never asked for the token'), landedSha: SHA('tested-Never asked for the token'), landedTreeSha: SHA('tested-tree-Never asked for the token'),
      aheadOfUpstream: 1, checks: [], pushedAs: 'OWNER', bypassedRules: ['x'],
    },
  });
  const unaskedReceipts = await h.prisma.sessionMergeReceipt.findMany({ where: { ownerId, detail: { path: ['integrationJobId'], equals: unasked!.jobId } } });
  assert.ok(unaskedReceipts.length > 0);
  assert.ok(unaskedReceipts.every((receipt) => (receipt.detail as { pushedAs?: string }).pushedAs === undefined));

  // A landing handed out PULL_REQUEST is never answered the owner's token.
  const prWs = await h.newWorkspace(ownerId, 'pull-request-only', { github: true });
  h.github.granted.set(prWs.installationId, GRANTED);
  await h.prisma.workspace.update({ where: { id: prWs.workspaceId }, data: { landingMode: 'PULL_REQUEST' } });
  await h.queuedLanding(ownerId, prWs, 'Default mode');
  const [prCommand] = await beatV2(h, prWs.runnerId, true);
  assert.equal(prCommand?.landVia, 'PULL_REQUEST');
  await receiveIntegrationJobProgress(h.prisma as never, prWs.runnerId, prCommand!.jobId, {
    claimGeneration: prCommand!.claimGeneration, leaseOwner: prCommand!.leaseOwner, phase: 'PUSH',
  }, ownerId);
  const prDoor = pushAsMeDoor(h, prWs.fullName);
  assert.match(await refusedWith(prDoor.service.ownerCredential({ id: prWs.runnerId, ownerId }, {
    workspaceId: prWs.workspaceId, host: 'github.com', path: prWs.fullName,
    jobId: prCommand!.jobId, claimGeneration: prCommand!.claimGeneration, leaseOwner: prCommand!.leaseOwner,
  })), /^PUSH_AS_ME_REFUSED: That landing was not handed out to push as you/);
});

test('(12) a refused Push as me lands through a pull request and the workspace says why', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('push-as-me-refused');
  await connectGithub(h, ownerId);
  const ws = await h.newWorkspace(ownerId, 'enforce-admins', { github: true });
  h.github.granted.set(ws.installationId, GRANTED);
  await h.prisma.workspace.update({ where: { id: ws.workspaceId }, data: { landingMode: 'PUSH_AS_ME' } });
  await h.queuedLanding(ownerId, ws, 'Refused for the owner too');
  const [command] = await beatV2(h, ws.runnerId, true);
  assert.equal(command?.landVia, 'PUSH_AS_ME');
  const refusedWords = 'GH006: Protected branch update failed for refs/heads/main. Changes must be made through a pull request.';
  const answered = await applyIntegrationJobResult(h.prisma as never, {
    jobId: command.jobId, runnerId: ws.runnerId, ownerId,
    body: { ...h.pullRequestResult(command, SHA('refused-head'), SHA('refused-tree')), pushRefusal: refusedWords },
  });
  assert.equal(answered.answer.state, 'PULL_REQUEST');
  const waiting = await h.job(command.jobId);
  const pr = await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: waiting.pullRequestId! } });
  assert.deepEqual({ via: (pr.refusal as { via: string }).via, message: (pr.refusal as { message: string }).message }, { via: 'PUSH_AS_ME', message: refusedWords });
  const { service, alerts } = pushAsMeDoor(h, ws.fullName);
  await service.afterJobResult(command.jobId);
  const recorded = (await h.prisma.workspace.findUniqueOrThrow({ where: { id: ws.workspaceId } })).pushAsMeRefusal as { branch: string; message: string };
  assert.equal(recorded.branch, 'main');
  assert.equal(recorded.message, refusedWords);
  assert.equal(alerts.length, 1, 'the first refusal on a workspace is announced');
  assert.equal(alerts[0]!.title, FIRST_REFUSAL_ALERT);
  await service.afterJobResult(command.jobId);
  assert.equal(alerts.length, 1, 'and only the first');
  // The landing view quotes it as the owner's refused push (§5.5).
  const [inFlight] = await readInFlightJobs(h.prisma as never, (await h.job(command.jobId)).projectId, command.jobId);
  assert.equal(inFlight?.pullRequest?.refusal?.via, 'PUSH_AS_ME');
});

test('(13) a session\'s Merge pushes as the owner once per operation', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('push-as-me-merge');
  await connectGithub(h, ownerId);
  const ws = await h.newWorkspace(ownerId, 'merge-as-me', { github: true });
  h.github.granted.set(ws.installationId, GRANTED);
  await h.prisma.workspace.update({ where: { id: ws.workspaceId }, data: { landingMode: 'PUSH_AS_ME' } });
  const sessionId = randomUUID();
  const operationId = randomUUID();
  const leaseOwner = randomUUID();
  await h.prisma.session.create({
    data: {
      id: sessionId, ownerId, creatorId: ownerId, workspaceId: ws.workspaceId, assignedRunnerId: ws.runnerId,
      title: 'Merge as me', prompt: 'merge', branch: `orbit/me-${sessionId.slice(0, 6)}`, isolationStatus: 'worktree',
      turnState: null, finishedAt: new Date(Date.now() - 60_000),
      mergeStatus: 'pending', mergeOperationId: operationId, mergeOperationOwner: leaseOwner, mergeTarget: 'main',
    },
  });
  const merge = { sessionId, operationId, leaseOwner, branch: 'orbit/me', workDir: '/srv/merge-as-me', targetBranch: 'main' };
  assert.equal((await h.door.withMergeLanding([merge], true, true))[0]?.landVia, 'PUSH_AS_ME');
  assert.equal((await h.door.withMergeLanding([merge], true, false))[0]?.landVia, 'PULL_REQUEST', 'no push-as-me/v1: the default');

  const { service, alerts } = pushAsMeDoor(h, ws.fullName);
  const ask = (overrides: Record<string, unknown> = {}) => service.ownerCredential({ id: ws.runnerId, ownerId }, {
    workspaceId: ws.workspaceId, host: 'github.com', path: ws.fullName, sessionId, mergeOperationId: operationId, leaseOwner, ...overrides,
  });
  assert.match(await refusedWith(ask({ mergeOperationId: randomUUID() })), /^PUSH_AS_ME_REFUSED: This runner does not hold that Merge/);
  assert.match(await refusedWith(ask({ jobId: randomUUID() })), /^PUSH_AS_ME_REFUSED: A Push as me request names one landing/);
  assert.equal((await ask()).password, OWNER_TOKEN);
  assert.equal((await h.prisma.session.findUniqueOrThrow({ where: { id: sessionId } })).mergeOwnerTokenFor, operationId);
  assert.match(await refusedWith(ask()), /^PUSH_AS_ME_ALREADY_ANSWERED/);
  assert.equal(alerts[0]?.title, SECOND_REQUEST_ALERT);

  // Refused by GitHub: the Merge's pull request is labelled as the owner's refused push, and the workspace keeps it.
  h.github.pushed.set(`orbit/land/${sessionId}`, SHA('merge-head'));
  const dto = {
    operationId, leaseOwner, status: 'pull_request' as const, sourceSha: SHA('merge-source'), pushedSha: SHA('merge-head'),
    rebaseBaseSha: SHA('merge-base'), targetBranch: 'main', landVia: 'PUSH_AS_ME' as const,
    pushRefusal: 'GH013: Repository rule violations found for refs/heads/main.',
  };
  const prId = await h.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "session" WHERE id = ${sessionId}::uuid FOR UPDATE`;
    return recordSessionMergePullRequest(tx as never, {
      sessionId, current: { ownerId, taskId: null, mergeCheckpointId: null, mergeRecoveryAction: null }, dto, modern: true,
    });
  });
  assert.equal(((await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: prId } })).refusal as { via: string }).via, 'PUSH_AS_ME');
  await service.afterMergeResult(sessionId, dto);
  assert.match(String(((await h.prisma.workspace.findUniqueOrThrow({ where: { id: ws.workspaceId } })).pushAsMeRefusal as { message: string }).message), /GH013/);
  // Accepted: the refusal is cleared.
  await service.afterMergeResult(sessionId, { ...dto, status: 'merged', pushedAs: 'OWNER' });
  assert.equal((await h.prisma.workspace.findUniqueOrThrow({ where: { id: ws.workspaceId } })).pushAsMeRefusal, null);
});

test('(14) the landing setting: GitHub workspaces only, Push as me needs a live connection, the owner signed in', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('landing-setting');
  const ws = await h.newWorkspace(ownerId, 'landing-setting', { github: true });
  const machine = await h.newWorkspace(ownerId, 'landing-setting-machine', { github: false });
  const workspaces = new WorkspacesService(h.prisma as never, new SessionsService(h.prisma as never, {} as never, {} as never));
  const code = async (promise: Promise<unknown>) => {
    try { await promise; } catch (error) { return ((error as { getResponse?: () => { code?: string } }).getResponse?.())?.code ?? String(error); }
    return 'OK';
  };
  assert.equal(await code(workspaces.update(ownerId, machine.workspaceId, { landingMode: 'PULL_REQUEST' })), 'WORKSPACE_NOT_FROM_GITHUB');
  assert.equal(await code(workspaces.update(ownerId, ws.workspaceId, { landingMode: 'PUSH_AS_ME' })), 'GITHUB_NOT_CONNECTED');
  // A new workspace defaults to Push as me (migration 1870), so the read reports that mode and
  // says why it cannot be carried; nothing fell back, because the setting is what was stored.
  let read = await workspaces.getWithUsage(ownerId, ws.workspaceId);
  assert.deepEqual(read.landing, { mode: 'PUSH_AS_ME', pushAsMe: { available: false, reason: 'GITHUB_NOT_CONNECTED' }, lastRefusal: null });
  assert.deepEqual((await workspaces.getWithUsage(ownerId, machine.workspaceId)).landing,
    { mode: null, pushAsMe: { available: false, reason: 'WORKSPACE_NOT_FROM_GITHUB' }, lastRefusal: null });
  await connectGithub(h, ownerId);
  assert.equal(await code(workspaces.update(ownerId, ws.workspaceId, { landingMode: 'PUSH_AS_ME' })), 'OK');
  read = await workspaces.getWithUsage(ownerId, ws.workspaceId);
  assert.deepEqual(read.landing, { mode: 'PUSH_AS_ME', pushAsMe: { available: true }, lastRefusal: null });
  // Saving another field leaves the setting where it is.
  await workspaces.update(ownerId, ws.workspaceId, { description: 'unrelated' });
  assert.equal((await h.prisma.workspace.findUniqueOrThrow({ where: { id: ws.workspaceId } })).landingMode, 'PUSH_AS_ME');

  // Only a signed-in owner chooses it: a token (a PAT an agent could hold, a terminal) is refused, and so is an agent's
  // MCP write, which names it as a field only the owner sets.
  const controller = new WorkspacesController(workspaces, {} as never);
  for (const credential of [
    { kind: 'PAT', tokenId: 't', scopes: ['workspaces:write'], workspaceIds: [] },
    undefined,
  ]) {
    // The refusal is thrown before the service is reached, so the call itself throws rather than returning a promise.
    assert.equal(await code(Promise.resolve().then(() =>
      controller.update({ ownerId, actorId: ownerId, email: 'x', credential } as never, ws.workspaceId, { landingMode: 'PULL_REQUEST' }))),
    'LANDING_MODE_OWNER_ONLY');
  }
  assert.equal(await code(Promise.resolve().then(() =>
    controller.update({ ownerId, actorId: ownerId, email: 'x', credential: { kind: 'LOGIN' } } as never, ws.workspaceId, { landingMode: 'PULL_REQUEST' }))), 'OK');
  assert.equal((await h.prisma.workspace.findUniqueOrThrow({ where: { id: ws.workspaceId } })).landingMode, 'PULL_REQUEST');
  assert.throws(() => sanitizeWorkspaceWrite({ landingMode: 'PUSH_AS_ME' }), (error: { getResponse?: () => { code?: string } }) =>
    error.getResponse?.()?.code === 'HUMAN_ONLY_WORKSPACE_FIELD');
});

//   (15) §16 Q1, early revocation: once a Push as me push reports back, the server refreshes the owner's connection
//        (the stored refresh token traded for a new pair, stored) and then revokes the token it handed out, by name,
//        with the App's credential — never the grant. The connection stays live under the new token. A refresh or a
//        revoke GitHub refuses still ends the landing as it ended, is recorded, leaves the connection live, and does
//        not reopen the attempt's one handout. A result reported once more retires nothing twice.

test('(15) §16 Q1: the owner\'s token is retired once the push reports back, and a failure is only recorded', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);

  /** A Push as me landing past its push boundary, the owner's token answered for it. */
  async function answeredLanding(label: string) {
    const ownerId = await h.newOwner(label);
    await connectGithub(h, ownerId);
    const ws = await h.newWorkspace(ownerId, label, { github: true });
    h.github.granted.set(ws.installationId, GRANTED);
    await h.prisma.workspace.update({ where: { id: ws.workspaceId }, data: { landingMode: 'PUSH_AS_ME' } });
    await h.queuedLanding(ownerId, ws, label);
    const [command] = await beatV2(h, ws.runnerId, true);
    assert.equal(command?.landVia, 'PUSH_AS_ME');
    await receiveIntegrationJobProgress(h.prisma as never, ws.runnerId, command.jobId, {
      claimGeneration: command.claimGeneration, leaseOwner: command.leaseOwner, phase: 'PUSH',
      testedSha: SHA(`tested-${label}`), testedTreeSha: SHA(`tested-tree-${label}`), sourceSha: WORK_TIP, targetShaBefore: UPSTREAM_TIP,
    }, ownerId);
    const door = pushAsMeDoor(h, ws.fullName);
    const logged: string[] = [];
    (door.service as unknown as { log: unknown }).log = { log: (line: string) => logged.push(line), warn: (line: string) => logged.push(`WARN ${line}`) };
    const ask = () => door.service.ownerCredential({ id: ws.runnerId, ownerId }, {
      workspaceId: ws.workspaceId, host: 'github.com', path: ws.fullName,
      jobId: command.jobId, claimGeneration: command.claimGeneration, leaseOwner: command.leaseOwner,
    });
    assert.equal((await ask()).password, OWNER_TOKEN);
    const land = (state: 'LANDED' | 'PULL_REQUEST') => applyIntegrationJobResult(h.prisma as never, {
      jobId: command.jobId, runnerId: ws.runnerId, ownerId,
      body: state === 'LANDED'
        ? {
          claimGeneration: command.claimGeneration, leaseOwner: command.leaseOwner, state: 'LANDED', phase: 'VERIFY',
          sourceSha: WORK_TIP, targetShaBefore: UPSTREAM_TIP, upstreamSha: UPSTREAM_TIP,
          testedSha: SHA(`tested-${label}`), testedTreeSha: SHA(`tested-tree-${label}`),
          landedSha: SHA(`tested-${label}`), landedTreeSha: SHA(`tested-tree-${label}`), aheadOfUpstream: 1, checks: [], pushedAs: 'OWNER',
        }
        : { ...h.pullRequestResult(command, SHA(`tested-${label}`), SHA(`tested-tree-${label}`)), pushRefusal: 'GH006: Protected branch update failed for refs/heads/main.' },
    });
    const connection = () => h.prisma.githubConnection.findUniqueOrThrow({ where: { ownerId } });
    return { ownerId, command, door, logged, ask, land, connection };
  }
  const calls = () => h.github.tokenCalls.splice(0);
  /** A retirement, failed or not, reopens no handout: the token is refused, and the claim keeps its one answer. */
  async function assertNoSecondHandout(landing: Awaited<ReturnType<typeof answeredLanding>>) {
    assert.match(await refusedWith(landing.ask()), /^PUSH_AS_ME_(REFUSED|ALREADY_ANSWERED)/);
    const row = await h.job(landing.command.jobId);
    assert.equal(row.ownerTokenGeneration, BigInt(landing.command.claimGeneration));
  }

  // Accepted: refreshed, then the handed token revoked by name, in that order; the connection lives on, rotated.
  const ok = await answeredLanding('retire-accepted');
  calls();
  assert.equal((await ok.land('LANDED')).answer.state, 'LANDED');
  const retired = await ok.door.service.afterJobResult(ok.command.jobId);
  assert.deepEqual(retired, { refreshed: true, revoked: 1, failure: null });
  const made = calls();
  assert.deepEqual(made.map((call) => call.kind), ['REFRESH', 'REVOKE'], 'the refresh comes first, then the revoke');
  assert.equal((made[0] as { refreshToken: string }).refreshToken, `ghr_${'r'.repeat(36)}`, 'the stored refresh token is traded');
  assert.equal((made[1] as { accessToken: string }).accessToken, OWNER_TOKEN, 'the token handed out is the one revoked');
  assert.equal((made[1] as { basic: string }).basic, `Basic ${Buffer.from('Iv1.prfake:client-secret').toString('base64')}`);
  assert.ok(!h.github.calls.some((call) => /\/grant$/.test(call.path)), 'the grant is never revoked');
  let row = await ok.connection();
  assert.match(decryptSecret(row.accessTokenEnc), /^ghu_rotated/, 'the new token is stored');
  assert.match(decryptSecret(row.refreshTokenEnc), /^ghr_rotated/);
  assert.ok(row.refreshExpiresAt.getTime() > Date.now() + 100 * 86_400_000, 'the connection is live');
  assert.ok(ok.logged.some((line) => line.includes(ok.command.jobId) && line.includes('was retired')));
  // Once: the same result reported again retires nothing more.
  assert.equal(await ok.door.service.afterJobResult(ok.command.jobId), null);
  assert.deepEqual(calls(), []);
  // And no second handout for that claim, whatever happened since: the claim is over, and it still records its one answer.
  await assertNoSecondHandout(ok);

  // A refused push that fell back to a pull request is retired the same way: the token was handed either way.
  const fell = await answeredLanding('retire-refused');
  calls();
  assert.equal((await fell.land('PULL_REQUEST')).answer.state, 'PULL_REQUEST');
  assert.deepEqual(await fell.door.service.afterJobResult(fell.command.jobId), { refreshed: true, revoked: 1, failure: null });
  assert.deepEqual(calls().map((call) => call.kind), ['REFRESH', 'REVOKE']);

  // GitHub refuses the refresh: nothing stored is revoked (the connection would be left with a dead token), the
  // connection is untouched and live, the landing stays LANDED, and the failure is recorded.
  const noRefresh = await answeredLanding('retire-refresh-fails');
  calls();
  h.github.refreshFails = true;
  const before = await noRefresh.connection();
  assert.equal((await noRefresh.land('LANDED')).answer.state, 'LANDED');
  const refreshFailed = await noRefresh.door.service.afterJobResult(noRefresh.command.jobId);
  h.github.refreshFails = false;
  assert.equal(refreshFailed?.refreshed, false);
  assert.equal(refreshFailed?.revoked, 0);
  assert.match(String(refreshFailed?.failure), /^the refresh failed: GitHub answered 400 bad_refresh_token/);
  assert.deepEqual(calls().map((call) => call.kind), ['REFRESH'], 'no revoke without a new token stored');
  row = await noRefresh.connection();
  assert.equal(row.accessTokenEnc, before.accessTokenEnc);
  assert.equal(row.refreshExpiresAt.getTime(), before.refreshExpiresAt.getTime(), 'the connection is not marked dead');
  assert.equal((await h.job(noRefresh.command.jobId)).state, 'LANDED');
  assert.ok(noRefresh.logged.some((line) => line.startsWith('WARN') && line.includes(noRefresh.command.jobId) && line.includes('not fully retired')));
  await assertNoSecondHandout(noRefresh);

  // GitHub refuses the revoke: the new pair is stored and the connection live; the failure is recorded.
  const noRevoke = await answeredLanding('retire-revoke-fails');
  calls();
  h.github.revokeFails = true;
  assert.equal((await noRevoke.land('LANDED')).answer.state, 'LANDED');
  const revokeFailed = await noRevoke.door.service.afterJobResult(noRevoke.command.jobId);
  h.github.revokeFails = false;
  assert.equal(revokeFailed?.refreshed, true);
  assert.equal(revokeFailed?.revoked, 0);
  assert.match(String(revokeFailed?.failure), /^a revoke failed: GitHub answered 500/);
  assert.deepEqual(calls().map((call) => call.kind), ['REFRESH', 'REVOKE']);
  row = await noRevoke.connection();
  assert.match(decryptSecret(row.accessTokenEnc), /^ghu_rotated/);
  assert.ok(row.refreshExpiresAt.getTime() > Date.now());
  assert.equal((await h.job(noRevoke.command.jobId)).state, 'LANDED');
  assert.ok(noRevoke.logged.some((line) => line.startsWith('WARN') && line.includes('not fully retired')));
  await assertNoSecondHandout(noRevoke);

  // A session's Merge: retired once its result reports back, refresh then revoke.
  const ownerId = await h.newOwner('retire-merge');
  await connectGithub(h, ownerId);
  const ws = await h.newWorkspace(ownerId, 'retire-merge', { github: true });
  await h.prisma.workspace.update({ where: { id: ws.workspaceId }, data: { landingMode: 'PUSH_AS_ME' } });
  const sessionId = randomUUID();
  const operationId = randomUUID();
  const leaseOwner = randomUUID();
  await h.prisma.session.create({
    data: {
      id: sessionId, ownerId, creatorId: ownerId, workspaceId: ws.workspaceId, assignedRunnerId: ws.runnerId,
      title: 'Retire after a merge', prompt: 'merge', branch: `orbit/ret-${sessionId.slice(0, 6)}`, isolationStatus: 'worktree',
      turnState: null, finishedAt: new Date(Date.now() - 60_000),
      mergeStatus: 'pending', mergeOperationId: operationId, mergeOperationOwner: leaseOwner, mergeTarget: 'main',
    },
  });
  const merge = pushAsMeDoor(h, ws.fullName);
  assert.equal((await merge.service.ownerCredential({ id: ws.runnerId, ownerId }, {
    workspaceId: ws.workspaceId, host: 'github.com', path: ws.fullName, sessionId, mergeOperationId: operationId, leaseOwner,
  })).password, OWNER_TOKEN);
  calls();
  const mergeResult = { operationId, leaseOwner, status: 'merged' as const, landVia: 'PUSH_AS_ME' as const, pushedAs: 'OWNER' as const, targetBranch: 'main' };
  assert.deepEqual(await merge.service.afterMergeResult(sessionId, mergeResult), { refreshed: true, revoked: 1, failure: null });
  const mergeCalls = calls();
  assert.deepEqual(mergeCalls.map((call) => call.kind), ['REFRESH', 'REVOKE']);
  assert.equal((mergeCalls[1] as { accessToken: string }).accessToken, OWNER_TOKEN);
  assert.equal(await merge.service.afterMergeResult(sessionId, mergeResult), null, 'once');
});

interface CandidateOptions {
  on?: { ownerId: string; ws: Awaited<ReturnType<Awaited<ReturnType<typeof harness>>['newWorkspace']>> };
  coordinated?: boolean;
  commitsOnly?: boolean;
  hardGuardrails?: Array<Record<string, string>>;
}

/** A candidate's plan of one step, which passed on the tree the candidate lands. */
async function passedPlan(
  h: Awaited<ReturnType<typeof harness>>, c: { candidateId: string; ownerId: string; commitSha: string; treeSha: string },
): Promise<void> {
  const { candidateId, ownerId } = c;
  const plan = await h.prisma.projectLandingPlan.create({
    data: {
      candidateId, ownerId, candidateCommitSha: c.commitSha, candidateTreeSha: c.treeSha, riskLevel: 'LOW', rationale: 'one step',
      staticDiffFindings: [], wikiSourcesUsed: [], explicitlySkipped: [],
    },
  });
  await h.prisma.projectLandingPlanStep.create({
    data: { planId: plan.id, candidateId, ownerId, stageIndex: 0, kind: 'SHELL', name: 'unit', why: 'unit', spec: { command: 'true' }, status: 'PASSED' },
  });
}

/** What a landing candidate's cases share: a prepared candidate, its landing claimed, and the credential door it asks. */
function candidateLandings(h: Awaited<ReturnType<typeof harness>>) {
  // `approveCandidate` reaches neither the Policy Gate nor the verifiers.
  const candidates = new LandingCandidateService(h.prisma as never, {} as never, {} as never);

  /**
   * A project coordinated from a Push as me workspace of its own, with one prepared and judged candidate in `state`.
   * `on` makes it another project of an earlier one's owner and workspace, so their landings share one line;
   * `coordinated: false` gives the project no coordinator, so only its PREPARE_CANDIDATE names a session;
   * `commitsOnly` is a candidate of commits with no task behind them.
   */
  async function candidateIn(state: 'PREPARING' | 'VERIFYING' | 'AWAITING_OWNER', label: string, options: CandidateOptions = {}) {
    const ownerId = options.on?.ownerId ?? await h.newOwner(label);
    if (!options.on) await connectGithub(h, ownerId);
    const ws = options.on?.ws ?? await h.newWorkspace(ownerId, label, { github: true });
    h.github.granted.set(ws.installationId, GRANTED);
    await h.prisma.workspace.update({ where: { id: ws.workspaceId }, data: { landingMode: 'PUSH_AS_ME' } });
    const [projectId, coordinatorSessionId, codebaseId, landingId, candidateId] = Array.from({ length: 5 }, () => randomUUID());
    await h.prisma.session.create({
      data: {
        id: coordinatorSessionId, ownerId, creatorId: ownerId, workspaceId: ws.workspaceId, assignedRunnerId: ws.runnerId,
        title: `coordinates ${label}`, prompt: 'coordinate', openedBy: 'COORDINATOR',
      },
    });
    await h.prisma.project.create({
      data: {
        id: projectId, ownerId, title: label, coordinatorWorkspaceId: ws.workspaceId,
        ...(options.coordinated === false ? {} : { coordinatorSessionId }),
      },
    });
    const repoUrl = `https://github.com/${ws.fullName}`;
    await h.prisma.projectCodebase.create({
      data: {
        id: codebaseId, ownerId, projectId, canonicalRepoUrl: repoUrl, upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/main',
        refAuthority: 'REMOTE', integrationRefSource: 'EXPLICIT',
      },
    });
    await h.prisma.projectLandingPolicy.create({
      data: { projectId, ownerId, policyText: 'Ask me.', authority: 'ASK_OWNER', policyRevision: 1, confirmedAt: new Date(), confirmedByUserId: ownerId, hardGuardrails: options.hardGuardrails ?? [] },
    });
    const task = await h.tasks.create(ownerId, {
      title: label, projectId, completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0,
    } as never);
    const candidateRef = `refs/heads/orbit/candidate/${candidateId}`;
    const commitSha = SHA(`candidate-${label}`);
    const treeSha = SHA(`candidate-tree-${label}`);
    const serialKey = `${repoUrl}::refs/heads/main`;
    await h.prisma.projectLanding.create({
      data: { id: landingId, ownerId, projectId, codebaseId, subject: 'CANDIDATE', episode: 1, sessionId: randomUUID() },
    });
    await ensureLandingSession(h.prisma as never, landingId);
    await h.prisma.projectLandingCandidate.create({
      data: {
        id: candidateId, projectId, codebaseId, ownerId, landingId, serialKey, policyRevision: 1, upstreamRef: 'refs/heads/main',
        sourceTaskIds: options.commitsOnly ? [] : [task.id],
        sourceCommits: options.commitsOnly ? [{ sha: WORK_TIP }] : [{ taskId: task.id, sha: WORK_TIP, ref: `refs/heads/orbit/task/${task.id}` }],
        baseSha: UPSTREAM_TIP, candidateCommitSha: commitSha, candidateTreeSha: treeSha, candidateRef, state,
        ...(state === 'AWAITING_OWNER' ? { gateVerdict: 'PASS', gateSummary: 'Verified' } : {}),
      },
    });
    await passedPlan(h, { candidateId, ownerId, commitSha, treeSha });
    if (options.coordinated === false) {
      await h.prisma.projectIntegrationJob.create({
        data: {
          projectId, ownerId, codebaseId, kind: 'PREPARE_CANDIDATE', generation: 1, sessionId: coordinatorSessionId, landingId,
          serialKey: `candidate:${candidateId}:PREPARE_CANDIDATE`, targetRef: candidateRef, upstreamRef: 'refs/heads/main', sourceRef: candidateRef,
          state: 'READY', testedSha: commitSha, testedTreeSha: treeSha, finishedAt: new Date(), idempotencyKey: `ij:v1:PREPARE_CANDIDATE:${candidateId}:1`,
        },
      });
    }
    return { ownerId, ws, projectId, coordinatorSessionId, codebaseId, landingId, candidateId, candidateRef, commitSha, treeSha, serialKey };
  }
  type Candidate = Awaited<ReturnType<typeof candidateIn>>;

  const door = (c: Candidate, command: IntegrationJobCommand) => {
    const { service, alerts } = pushAsMeDoor(h, c.ws.fullName);
    const ask = (overrides: Record<string, unknown> = {}) => service.ownerCredential({ id: c.ws.runnerId, ownerId: c.ownerId }, {
      workspaceId: c.ws.workspaceId, host: 'github.com', path: `${c.ws.fullName}.git`,
      jobId: command.jobId, claimGeneration: command.claimGeneration, leaseOwner: command.leaseOwner, ...overrides,
    });
    return { service, alerts, ask };
  };
  const reportPush = (c: Candidate, command: IntegrationJobCommand) => receiveIntegrationJobProgress(h.prisma as never, c.ws.runnerId, command.jobId, {
    claimGeneration: command.claimGeneration, leaseOwner: command.leaseOwner, phase: 'PUSH',
    testedSha: c.commitSha, testedTreeSha: c.treeSha, sourceSha: c.commitSha, targetShaBefore: UPSTREAM_TIP,
  }, c.ownerId);
  /** The owner's own approval queues the LAND_CANDIDATE, and a v2 runner claims it. */
  async function landing(label: string, options: CandidateOptions = {}, landVia: 'PUSH_AS_ME' | 'PULL_REQUEST' = 'PUSH_AS_ME') {
    const c = await candidateIn('AWAITING_OWNER', label, options);
    const approved = await candidates.approveCandidate({
      ownerId: c.ownerId, projectId: c.projectId, candidateId: c.candidateId, actingSessionId: undefined, candidateTreeSha: c.treeSha, policyRevision: 1,
    });
    const [command] = await beatV2(h, c.ws.runnerId, true);
    assert.equal(command?.jobId, approved.landJobId);
    assert.equal(command.kind, 'LAND_CANDIDATE');
    assert.equal(command.landVia, landVia);
    assert.equal(command.reportBeforePush, true);
    return { c, command, ...door(c, command) };
  }

  return { candidateIn, door, reportPush, landing };
}

test('(17) §5.2: a project\'s landing attempt (LAND_CANDIDATE) pushes as the owner once; the candidate\'s other jobs never do', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const { candidateIn, door, reportPush, landing } = candidateLandings(h);
  const land = await landing('candidate-as-me');
  const workspaceRefusal = async (c: { ws: { workspaceId: string } }) =>
    (await h.prisma.workspace.findUniqueOrThrow({ where: { id: c.ws.workspaceId } })).pushAsMeRefusal as { branch: string; message: string } | null;
  // What an earlier refused landing left, for this accepted one to clear.
  await h.prisma.workspace.update({
    where: { id: land.c.ws.workspaceId }, data: { pushAsMeRefusal: { branch: 'main', message: 'GH006: an earlier landing', at: new Date().toISOString() } },
  });
  // The workspace the door reads is the coordinator session's, which the job was queued under.
  assert.equal((await h.job(land.command.jobId)).sessionId, land.c.coordinatorSessionId);
  assert.match(await refusedWith(land.ask()), /^PUSH_AS_ME_REFUSED: That landing has not reached its push yet/);
  await reportPush(land.c, land.command);
  assert.equal((await h.job(land.command.jobId)).pushReportedGeneration, BigInt(land.command.claimGeneration));
  assert.match(await refusedWith(land.ask({ leaseOwner: randomUUID() })), /^PUSH_AS_ME_REFUSED: This runner does not hold/);
  assert.match(await refusedWith(land.ask({ claimGeneration: String(BigInt(land.command.claimGeneration) + 1n) })), /^PUSH_AS_ME_REFUSED: This runner does not hold/);
  assert.equal((await h.job(land.command.jobId)).ownerTokenGeneration, null, 'no refused request spent the answer');
  assert.equal((await land.ask()).password, OWNER_TOKEN);
  assert.equal((await h.job(land.command.jobId)).ownerTokenGeneration, BigInt(land.command.claimGeneration));
  assert.match(await refusedWith(land.ask()), /^PUSH_AS_ME_ALREADY_ANSWERED/);
  assert.deepEqual(land.alerts.map((alert) => alert.title), [SECOND_REQUEST_ALERT]);

  // LANDED: the receipt says it went as the owner and past which rules, and the token is retired.
  const bypassedRules = ['Required status check "JavaScript" is expected.'];
  h.github.tokenCalls.splice(0);
  const landed = await applyIntegrationJobResult(h.prisma as never, {
    jobId: land.command.jobId, runnerId: land.c.ws.runnerId, ownerId: land.c.ownerId,
    body: {
      claimGeneration: land.command.claimGeneration, leaseOwner: land.command.leaseOwner, state: 'LANDED', phase: 'VERIFY',
      sourceSha: land.c.commitSha, targetShaBefore: UPSTREAM_TIP, upstreamSha: UPSTREAM_TIP, testedSha: land.c.commitSha, testedTreeSha: land.c.treeSha,
      landedSha: land.c.commitSha, landedTreeSha: land.c.treeSha, pushedAs: 'OWNER', bypassedRules,
    },
  });
  assert.equal(landed.answer.state, 'LANDED');
  assert.equal(landed.answer.receiptIds.length, 1);
  const receipt = await h.prisma.sessionMergeReceipt.findUniqueOrThrow({ where: { id: landed.answer.receiptIds[0]! } });
  const detail = receipt.detail as { pushedAs?: string; bypassedRules?: string[] };
  assert.equal(detail.pushedAs, 'OWNER');
  assert.deepEqual(detail.bypassedRules, bypassedRules);
  assert.equal((await h.prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: land.c.candidateId } })).state, 'LANDED');
  assert.deepEqual(await land.service.afterJobResult(land.command.jobId), { refreshed: true, revoked: 1, failure: null });
  assert.deepEqual(h.github.tokenCalls.splice(0).map((call) => call.kind), ['REFRESH', 'REVOKE']);
  assert.equal(await workspaceRefusal(land.c), null, 'an accepted landing clears what the last refused one left');
  const landedFact = await resultFact(h, land.command.jobId);
  assert.equal(landedFact.state, 'LANDED');
  assert.equal(landedFact.pushedAs, 'OWNER');
  assert.deepEqual(landedFact.bypassedRules, bypassedRules);

  // GitHub refuses the owner too: a pull request with its words, kept on the workspace, and the token retired all the same.
  const refused = await landing('candidate-refused');
  await reportPush(refused.c, refused.command);
  assert.equal((await refused.ask()).password, OWNER_TOKEN);
  const waiting = await applyIntegrationJobResult(h.prisma as never, {
    jobId: refused.command.jobId, runnerId: refused.c.ws.runnerId, ownerId: refused.c.ownerId,
    body: { ...h.pullRequestResult(refused.command, refused.c.commitSha, refused.c.treeSha), sourceSha: refused.c.commitSha },
  });
  assert.equal(waiting.answer.state, 'PULL_REQUEST');
  assert.deepEqual(await refused.service.afterJobResult(refused.command.jobId), { refreshed: true, revoked: 1, failure: null });
  const kept = await workspaceRefusal(refused.c);
  assert.equal(kept?.branch, 'main');
  assert.match(kept?.message ?? '', /^GH006/);
  assert.deepEqual(refused.alerts.map((alert) => alert.title), [FIRST_REFUSAL_ALERT]);

  // The jobs that prepare and verify a candidate are not landings. Neither is handed out PUSH_AS_ME; with that and the
  // push report forced onto the row, so that every other condition holds, the kind alone still refuses them.
  for (const [kind, state] of [['PREPARE_CANDIDATE', 'PREPARING'], ['LANDING_STEP_SHELL', 'VERIFYING']] as const) {
    const c = await candidateIn(state, `not-a-landing-${state.toLowerCase()}`);
    const jobId = randomUUID();
    await h.prisma.projectIntegrationJob.create({
      data: {
        id: jobId, projectId: c.projectId, ownerId: c.ownerId, codebaseId: c.codebaseId, kind, generation: 1, sessionId: c.coordinatorSessionId,
        landingId: c.landingId, serialKey: `candidate:${c.candidateId}:${kind}`, targetRef: c.candidateRef, upstreamRef: 'refs/heads/main',
        sourceRef: c.candidateRef, state: 'QUEUED', idempotencyKey: `ij:v1:${kind}:${c.candidateId}:1`,
      },
    });
    const [command] = await beatV2(h, c.ws.runnerId, true);
    assert.equal(command?.jobId, jobId);
    assert.equal(command.kind, kind);
    assert.equal(command.landVia, undefined, `${kind} is handed no landing mode`);
    await h.prisma.projectIntegrationJob.update({
      where: { id: jobId }, data: { landVia: 'PUSH_AS_ME', pushReportedGeneration: BigInt(command.claimGeneration) },
    });
    assert.match(await refusedWith(door(c, command).ask()), /^PUSH_AS_ME_REFUSED: Only a landing pushes as you/, kind);
    assert.equal((await h.job(jobId)).ownerTokenGeneration, null);
  }
});

/** A LANDED result for a candidate's landing, pushed as the owner unless a case says otherwise. */
function landedBody(
  land: { c: { commitSha: string; treeSha: string }; command: IntegrationJobCommand },
  options: { pushedAs?: 'OWNER' | null; bypassedRules?: string[] } = {},
) {
  return {
    claimGeneration: land.command.claimGeneration, leaseOwner: land.command.leaseOwner, state: 'LANDED' as const, phase: 'VERIFY' as const,
    sourceSha: land.c.commitSha, targetShaBefore: UPSTREAM_TIP, upstreamSha: UPSTREAM_TIP, testedSha: land.c.commitSha, testedTreeSha: land.c.treeSha,
    landedSha: land.c.commitSha, landedTreeSha: land.c.treeSha,
    ...(options.pushedAs === null ? {} : { pushedAs: 'OWNER' as const, bypassedRules: options.bypassedRules ?? [] }),
  };
}

/** Go's `pushAsMeUnavailablePrefix` (src/runner-go/push_as_me.go), and why Orbit answered no token. */
const ORBIT_REFUSED = 'Orbit could not use your GitHub account for this push: Your GitHub account is not connected to Orbit any more: connect GitHub again.';

test('(18) §5.5: a push Orbit had no token for is not GitHub\'s refusal, and REQUIRE_GITHUB_PR comes before Push as me', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const { reportPush, landing } = candidateLandings(h);

  for (const answered of [false, true]) {
    const land = await landing(`orbit-refused-${answered ? 'after' : 'before'}-the-token`);
    await reportPush(land.c, land.command);
    if (answered) assert.equal((await land.ask()).password, OWNER_TOKEN);
    const waiting = await applyIntegrationJobResult(h.prisma as never, {
      jobId: land.command.jobId, runnerId: land.c.ws.runnerId, ownerId: land.c.ownerId,
      body: { ...h.pullRequestResult(land.command, land.c.commitSha, land.c.treeSha), sourceSha: land.c.commitSha, pushRefusal: ORBIT_REFUSED },
    });
    assert.equal(waiting.answer.state, 'PULL_REQUEST');
    h.github.tokenCalls.splice(0);
    assert.deepEqual(
      await land.service.afterJobResult(land.command.jobId), answered ? { refreshed: true, revoked: 1, failure: null } : null,
    );
    assert.deepEqual(h.github.tokenCalls.map((call) => call.kind), answered ? ['REFRESH', 'REVOKE'] : []);
    const workspace = await h.prisma.workspace.findUniqueOrThrow({ where: { id: land.c.ws.workspaceId } });
    assert.equal(workspace.pushAsMeRefusal, null, 'the workspace keeps only what GitHub refused');
    assert.equal(land.alerts.length, 0, 'and nobody is told GitHub refused');
    const pr = await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: (await h.job(land.command.jobId)).pullRequestId! } });
    assert.equal((pr.refusal as { message: string }).message, ORBIT_REFUSED);

    // A session's Merge from the same workspace: the same words, the same silence; GitHub's own words are kept.
    const merged = { landVia: 'PUSH_AS_ME' as const, status: 'pull_request' as const, targetBranch: 'main', operationId: randomUUID(), leaseOwner: randomUUID() };
    await land.service.afterMergeResult(land.c.coordinatorSessionId, { ...merged, pushRefusal: ORBIT_REFUSED });
    assert.equal((await h.prisma.workspace.findUniqueOrThrow({ where: { id: land.c.ws.workspaceId } })).pushAsMeRefusal, null);
    assert.equal(land.alerts.length, 0);
    await land.service.afterMergeResult(land.c.coordinatorSessionId, { ...merged, pushRefusal: 'GH006: Protected branch update failed for refs/heads/main.' });
    assert.deepEqual(land.alerts.map((alert) => alert.title), [FIRST_REFUSAL_ALERT]);
  }

  const pinned = await landing('requires-a-pull-request', { hardGuardrails: [{ kind: 'REQUIRE_GITHUB_PR' }] }, 'PULL_REQUEST');
  await reportPush(pinned.c, pinned.command);
  assert.match(await refusedWith(pinned.ask()), /^PUSH_AS_ME_REFUSED/);
  assert.equal((await h.job(pinned.command.jobId)).ownerTokenGeneration, null);
});

test('(19) a project with no coordinator lands as the owner, and a candidate of commits alone says so on its timeline', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const { reportPush, landing } = candidateLandings(h);
  const land = await landing('no-coordinator', { coordinated: false, commitsOnly: true });
  assert.equal((await h.prisma.project.findUniqueOrThrow({ where: { id: land.c.projectId } })).coordinatorSessionId, null);
  assert.equal((await h.job(land.command.jobId)).sessionId, land.c.coordinatorSessionId, 'the session its PREPARE_CANDIDATE ran under');
  await reportPush(land.c, land.command);
  await h.prisma.workspace.update({
    where: { id: land.c.ws.workspaceId }, data: { pushAsMeRefusal: { branch: 'main', message: 'GH006: an earlier landing', at: new Date().toISOString() } },
  });

  // The session is purged while the runner is pushing: the project's own workspace still names the landing's.
  await h.prisma.session.delete({ where: { id: land.c.coordinatorSessionId } });
  assert.equal((await land.ask()).password, OWNER_TOKEN);
  const bypassedRules = ['Changes must be made through a pull request.'];
  const landed = await applyIntegrationJobResult(h.prisma as never, {
    jobId: land.command.jobId, runnerId: land.c.ws.runnerId, ownerId: land.c.ownerId, body: landedBody(land, { bypassedRules }),
  });
  assert.equal(landed.answer.state, 'LANDED');
  assert.deepEqual(landed.answer.receiptIds, [], 'no task, no receipt');
  const fact = await resultFact(h, land.command.jobId);
  assert.equal(fact.pushedAs, 'OWNER');
  assert.deepEqual(fact.bypassedRules, bypassedRules);
  assert.deepEqual(await land.service.afterJobResult(land.command.jobId), { refreshed: true, revoked: 1, failure: null });
  assert.equal((await h.prisma.workspace.findUniqueOrThrow({ where: { id: land.c.ws.workspaceId } })).pushAsMeRefusal, null);

  // Refused by GitHub with no session left either: the workspace the refusal is kept on is the project's.
  const refused = await landing('no-coordinator-refused', { coordinated: false });
  await reportPush(refused.c, refused.command);
  await h.prisma.session.delete({ where: { id: refused.c.coordinatorSessionId } });
  await applyIntegrationJobResult(h.prisma as never, {
    jobId: refused.command.jobId, runnerId: refused.c.ws.runnerId, ownerId: refused.c.ownerId,
    body: { ...h.pullRequestResult(refused.command, refused.c.commitSha, refused.c.treeSha), sourceSha: refused.c.commitSha },
  });
  await refused.service.afterJobResult(refused.command.jobId);
  const kept = (await h.prisma.workspace.findUniqueOrThrow({ where: { id: refused.c.ws.workspaceId } })).pushAsMeRefusal as { branch: string; message: string } | null;
  assert.equal(kept?.branch, 'main');
  assert.match(kept?.message ?? '', /^GH006/);
});

test('(20) J-T10 and J12: an abandoned landing gives its token back, and the next one on the line finds its push', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const { reportPush, landing } = candidateLandings(h);
  let on: CandidateOptions['on'];
  const lost: Array<{ jobId: string; commitSha: string; commitsOnly: boolean }> = [];

  for (const commitsOnly of [false, true]) {
    const land = await landing(`abandoned-${commitsOnly ? 'commits' : 'task'}`, { on, commitsOnly });
    on = { ownerId: land.c.ownerId, ws: land.c.ws };
    await reportPush(land.c, land.command);
    // The first abandon retired the token it was handed, so the next landing is handed the one that replaced it.
    assert.equal((await land.ask()).password === OWNER_TOKEN, lost.length === 0);
    const delivered: string[][] = [];
    const openItems = { deliverForItems: async (ids: string[]) => { delivered.push(ids); } };
    const aftermath = new IntegrationAbandonAftermath(
      h.prisma as never, openItems as never, land.service, h.promotions, { deliverProjectFactsAfterCommit: async () => undefined } as never,
      new LandingCandidateService(h.prisma as never, {} as never, {} as never, undefined, openItems as never),
    );
    const controller = new ProjectIntegrationRetryController(openItems as never, h.relay, aftermath);
    const abandon = () => controller.abandonIntegrationJob({ userId: land.c.ownerId } as never, land.c.projectId, land.command.jobId, undefined);
    h.github.tokenCalls.splice(0);
    // Its runner reported a moment ago, so nothing ends and the token stays with it.
    assert.match(await refusedWith(abandon()), /LEASE_LIVE/);
    assert.equal(h.github.tokenCalls.length, 0);
    await h.sql.query(`UPDATE "project_integration_job" SET "heartbeat_at" = now() - interval '11 minutes' WHERE "id" = $1::uuid`, [land.command.jobId]);
    const abandoned = await abandon();
    assert.equal(abandoned.errorCode, 'PUSH_OUTCOME_UNKNOWN');
    assert.deepEqual(h.github.tokenCalls.map((call) => call.kind), ['REFRESH', 'REVOKE'], 'the token is retired with the abandon');
    const ended = await h.job(land.command.jobId);
    assert.equal(ended.state, 'ERROR');
    assert.equal(ended.claimGeneration, BigInt(land.command.claimGeneration) + 1n);
    assert.equal((await resultFact(h, land.command.jobId)).state, 'ERROR');
    assert.equal((await h.prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: land.c.candidateId } })).state, 'FAILED', 'the candidate is not left LANDING');
    // The runner was alive after all: its late answer changes nothing.
    assert.equal((await applyIntegrationJobResult(h.prisma as never, {
      jobId: land.command.jobId, runnerId: land.c.ws.runnerId, ownerId: land.c.ownerId, body: landedBody(land),
    })).answer.accepted, false);
    lost.push({ jobId: land.command.jobId, commitSha: land.c.commitSha, commitsOnly });
    assert.ok(delivered.flat().length > 0, 'the item about the lost landing is delivered');
  }

  // The next landing on the line is asked about both, finds both, and each is answered once.
  const finder = await landing('finds-the-lost-pushes', { on });
  assert.deepEqual((finder.command.unknownPushes ?? []).map((push) => push.jobId).sort(), lost.map((push) => push.jobId).sort());
  await reportPush(finder.c, finder.command);
  const found = await applyIntegrationJobResult(h.prisma as never, {
    jobId: finder.command.jobId, runnerId: finder.c.ws.runnerId, ownerId: finder.c.ownerId,
    body: { ...landedBody(finder, { pushedAs: null }), unknownPushes: lost.map((push) => ({ jobId: push.jobId, landed: true })) },
  });
  assert.equal(found.answer.state, 'LANDED');
  assert.equal(found.answer.receiptIds.length, 2, 'its own receipt and the lost task landing\'s');
  for (const push of lost) {
    const receipts = await h.prisma.sessionMergeReceipt.findMany({ where: { detail: { path: ['integrationJobId'], equals: push.jobId } } });
    assert.equal(receipts.length, push.commitsOnly ? 0 : 1);
    if (receipts[0]) assert.equal(receipts[0].targetShaAfter, push.commitSha);
    const [fact] = await h.prisma.projectIntegrationJobEvent.findMany({ where: { jobId: push.jobId, key: 'unknown-push-recovered' } });
    assert.equal((fact?.data as { foundByJobId?: string } | undefined)?.foundByJobId, finder.command.jobId);
  }

  // Nothing is asked again; and main's moved commits are read as the queue's own, or as somebody else's.
  const outside = SHA('a hand push');
  const moved = await landing('main-moved', { on });
  assert.deepEqual(moved.command.unknownPushes ?? [], []);
  await applyIntegrationJobResult(h.prisma as never, {
    jobId: moved.command.jobId, runnerId: moved.c.ws.runnerId, ownerId: moved.c.ownerId,
    body: {
      claimGeneration: moved.command.claimGeneration, leaseOwner: moved.command.leaseOwner, state: 'ERROR', phase: 'PUSH',
      upstreamSha: outside, errorCode: 'TARGET_MOVED', errorDetail: { newBaseSha: outside },
      upstreamMovedCommits: { total: 2, commits: [{ sha: finder.c.commitSha, subject: 'the finder' }, { sha: outside, subject: 'by hand' }] },
    } as never,
  });
  assert.deepEqual((await h.job(moved.command.jobId)).upstreamMovedCommits, {
    total: 2,
    commits: [
      { sha: finder.c.commitSha, subject: 'the finder', outsideQueue: false, landedBy: { jobId: finder.command.jobId, candidateId: finder.c.candidateId } },
      { sha: outside, subject: 'by hand', outsideQueue: true },
    ],
  });
});

// ── the failure paths (design §4.2 J-T16 to J-T20, §4.5, §4.6) ─────────────────────────────────────────────────────

type Harness = Awaited<ReturnType<typeof harness>>;

/** A protected main's landing, waiting on its open pull request (J-T14, then the door opened it). */
async function waitingOnPullRequest(h: Harness, ownerId: string, label: string) {
  const cloud = await h.newWorkspace(ownerId, label.replace(/[^a-z0-9]+/gi, '-').toLowerCase(), { github: true });
  h.github.granted.set(cloud.installationId, GRANTED);
  const landing = await h.queuedLanding(ownerId, cloud, label);
  const [command] = await h.beat(cloud.runnerId, true);
  assert.equal(command?.landVia, 'PULL_REQUEST');
  const head = SHA(`${label}-head`);
  const answered = await applyIntegrationJobResult(h.prisma as never, {
    jobId: command.jobId, runnerId: cloud.runnerId, ownerId, body: h.pullRequestResult(command, head, SHA(`${label}-tree`)),
  });
  assert.equal(answered.answer.state, 'PULL_REQUEST');
  const scenario = h.github.scenario(cloud.fullName);
  scenario.mergeStateStatus = 'BLOCKED';
  scenario.checks = [{ name: 'PostgreSQL specs', required: true, status: 'IN_PROGRESS', conclusion: null }];
  await h.door.advance(answered.after!.pullRequestIds!);
  const prId = (await h.job(command.jobId)).pullRequestId!;
  const pr = await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: prId } });
  assert.equal(pr.state, 'OPEN');
  return { cloud, landing, command, head, prId, number: pr.number!, scenario };
}

/** The runner's next generation answering PULL_REQUEST: it pushed `head` to the same landing branch. */
async function pushAgain(h: Harness, ownerId: string, cloud: { runnerId: string }, command: IntegrationJobCommand, head: string, source = WORK_TIP) {
  const body = { ...h.pullRequestResult(command, head, SHA(`tree-of-${head}`)), sourceSha: source };
  for (const pull of h.github.pulls) if (pull.head === (command.landingRef ?? '').replace('refs/heads/', '') && pull.state === 'OPEN') pull.headSha = head;
  return applyIntegrationJobResult(h.prisma as never, { jobId: command.jobId, runnerId: cloud.runnerId, ownerId, body });
}

/** A landing attempt of one DONE task, waiting on the pull request `door` opened for it. */
async function candidateWaitingOnPullRequest(h: Harness, door: PullRequestDoorService, label: string) {
  const { c, command } = await candidateLandings(h).landing(label, { hardGuardrails: [{ kind: 'REQUIRE_GITHUB_PR' }] }, 'PULL_REQUEST');
  const { sourceTaskIds: [taskId] } = await h.prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c.candidateId } });
  await h.sql.query(`UPDATE "task" SET "status" = 'DONE' WHERE "id" = $1::uuid`, [taskId]);
  const answered = await applyIntegrationJobResult(h.prisma as never, {
    jobId: command.jobId, runnerId: c.ws.runnerId, ownerId: c.ownerId,
    body: { ...h.pullRequestResult(command, c.commitSha, c.treeSha), sourceSha: c.commitSha },
  });
  const [prId] = answered.after!.pullRequestIds!;
  const scenario = h.github.scenario(c.ws.fullName);
  scenario.mergeStateStatus = 'BLOCKED';
  scenario.baseSha = UPSTREAM_TIP;
  scenario.mergeTree = () => c.treeSha;
  await door.advance([prId]);
  const branch = command.landingRef!.replace('refs/heads/', '');
  const candidate = () => h.prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c.candidateId } });
  const pr = () => h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: prId } });
  const pull = () => h.github.pulls.find((row) => row.head === branch)!;
  assert.equal((await candidate()).state, 'PULL_REQUEST');
  assert.equal((await h.job(command.jobId)).state, 'PULL_REQUEST');
  assert.equal((await pr()).state, 'OPEN');
  const merges = () => h.github.calls.filter((call) => call.method === 'PUT' && call.path.includes(`/${c.ws.fullName}/`)).length;
  return { c, taskId, command, jobId: command.jobId, prId, branch, scenario, candidate, pr, pull, merges };
}

/** A candidate service that reaches neither the Policy Gate nor the verifiers, and has no sandbox to stop. */
function landingCandidatesOf(h: Harness): LandingCandidateService {
  return new LandingCandidateService(
    h.prisma as never, {} as never, { stopStepSandboxes: async () => [], deleteShellStepSandboxes: async () => undefined } as never,
  );
}

const ACTIONS_LOG = [
  '2026-11-23T10:00:00.0000000Z ##[group]Run npm run test:pg',
  '2026-11-23T10:00:01.0000000Z > orbit@ test:pg',
  '2026-11-23T10:00:02.0000000Z token=ghp_abcdefghijklmnopqrstuvwxyz0123456789',
  '2026-11-23T10:00:03.0000000Z not ok 14 - the review wait merges after approval',
  '2026-11-23T10:00:04.0000000Z ##[error]AssertionError: expected LANDED, got PULL_REQUEST',
  '2026-11-23T10:00:05.0000000Z ##[error]Process completed with exit code 1.',
].join('\n');

test('(21) a cancelled candidate, a settled landing and a candidate whose task left are never merged, and tell nobody about a review', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const candidates = landingCandidatesOf(h);
  const told: string[] = [];
  const door = h.doorWith({
    landingCandidates: candidates,
    push: { notifyOwner: async (_owner: string, input: { title: string }) => { told.push(input.title); return { delivered: true, devices: 1 }; } },
  });
  const tasks = new TasksService(
    h.prisma as never, {} as never, { publishTaskChanged() {}, publishForUser() {} } as never,
    ...(Array(17).fill(undefined) as []), candidates as never,
  );
  assert.equal((tasks as unknown as { landingCandidates: unknown }).landingCandidates, candidates, 'the service is in its own parameter');

  /** A candidate waiting on its pull request, and what becomes of the pull request once nothing waits on it. */
  async function waiting(label: string) {
    const w = await candidateWaitingOnPullRequest(h, door, label);
    const { prId, scenario, pr, merges } = w;
    /** GitHub now asks for a review, then would merge it; the door reads it each time. */
    async function assertLeftAlone(why: string) {
      told.splice(0);
      scenario.reviewDecision = 'REVIEW_REQUIRED';
      scenario.mergeStateStatus = 'BLOCKED';
      await door.reread(prId);
      assert.equal((await pr()).condition, 'REVIEW_REQUIRED', `${why}: the door did read the pull request`);
      assert.deepEqual(told, [], `${why}: nobody is told about a review`);
      assert.equal((await pr()).reviewAnnouncedAt, null);
      scenario.reviewDecision = 'APPROVED';
      scenario.mergeStateStatus = 'CLEAN';
      await door.reread(prId);
      assert.equal((await pr()).condition, 'MERGEABLE');
      assert.equal(merges(), 0, `${why}: nothing is merged`);
      assert.equal((await pr()).state, 'OPEN');
    }
    /** The same two answers once the landing settled: nobody is told, nothing is merged, and it is closed (§4.8). */
    async function assertClosed(why: string) {
      told.splice(0);
      scenario.reviewDecision = 'REVIEW_REQUIRED';
      scenario.mergeStateStatus = 'BLOCKED';
      await door.reread(prId);
      scenario.reviewDecision = 'APPROVED';
      scenario.mergeStateStatus = 'CLEAN';
      await door.reread(prId);
      assert.deepEqual(told, [], `${why}: nobody is told about a review`);
      assert.equal(merges(), 0, `${why}: nothing is merged`);
      assert.equal((await pr()).state, 'CLOSED', `${why}: its pull request is closed`);
    }
    return { ...w, assertLeftAlone, assertClosed };
  }
  const reopen = { status: 'OPEN', supersededByTaskId: null, terminalReason: null } as never;

  // The control: a candidate still waiting is announced once and merged, by the same door and the same answers.
  const live = await waiting('candidate-still-waiting');
  live.scenario.reviewDecision = 'REVIEW_REQUIRED';
  await door.reread(live.prId);
  assert.deepEqual(told, ['Waiting for review']);
  live.scenario.reviewDecision = 'APPROVED';
  live.scenario.mergeStateStatus = 'CLEAN';
  await door.reread(live.prId);
  assert.equal(live.merges(), 1);
  assert.equal((await h.job(live.jobId)).state, 'LANDED');
  assert.equal((await live.candidate()).state, 'LANDED');

  // Cancelled: the job ends in the cancel's own transaction, with its line on the timeline.
  const cancelled = await waiting('candidate-cancelled');
  await candidates.cancelOrSupersedeCandidate({
    ownerId: cancelled.c.ownerId, candidateId: cancelled.c.candidateId, targetState: 'CANCELLED', reason: 'Cancelled by owner',
  });
  const [ended, candidate] = [await h.job(cancelled.jobId), await cancelled.candidate()];
  assert.equal(candidate.state, 'CANCELLED');
  assert.equal(ended.state, 'CANCELLED');
  assert.deepEqual(ended.finishedAt, candidate.settledAt, 'one transaction, one moment');
  assert.deepEqual(ended.cancelRequestedAt, candidate.settledAt);
  const line = await h.prisma.projectIntegrationJobEvent.findFirst({ where: { jobId: cancelled.jobId, kind: 'CANCELLED' } });
  assert.equal(line?.reason, 'Cancelled by owner');
  assert.ok((await h.prisma.projectLanding.findUniqueOrThrow({ where: { id: cancelled.c.landingId } })).settledAt);
  await cancelled.assertClosed('a cancelled candidate');

  // A job left in PULL_REQUEST does not speak for a landing that settled, nor for a candidate that moved on.
  const settled = await waiting('landing-settled');
  await h.sql.query(`UPDATE "project_landing" SET "settled_at" = now(), "settled_as" = 'CANCELLED' WHERE "id" = $1::uuid`, [settled.c.landingId]);
  await settled.assertClosed('a settled landing');
  assert.equal((await h.job(settled.jobId)).state, 'PULL_REQUEST');
  const movedOn = await waiting('candidate-moved-on');
  await h.sql.query(`UPDATE "project_landing_candidate" SET "state" = 'SUPERSEDED', "settled_at" = now() WHERE "id" = $1::uuid`, [movedOn.c.candidateId]);
  await movedOn.assertLeftAlone('a candidate no longer in PULL_REQUEST');
  assert.equal((await h.job(movedOn.jobId)).state, 'PULL_REQUEST');

  // Its task reopened: the task's own write cancels the candidate.
  const reopened = await waiting('task-reopened');
  await tasks.update(reopened.c.ownerId, reopened.taskId, reopen);
  assert.equal((await reopened.candidate()).state, 'CANCELLED');
  assert.equal((await h.job(reopened.jobId)).state, 'CANCELLED');
  await reopened.assertClosed('a reopened task');

  // The process stopped between the task's commit and that cancel (`h.tasks` cancels no candidate): the door asks about
  // the tasks itself, and cancels the candidate instead of announcing or merging it.
  const leaves: Record<string, (w: Awaited<ReturnType<typeof waiting>>) => Promise<unknown>> = {
    reopened: (w) => h.tasks.update(w.c.ownerId, w.taskId, reopen),
    cancelled: (w) => h.sql.query(`UPDATE "task" SET "status" = 'CANCELLED' WHERE "id" = $1::uuid`, [w.taskId]),
    deleted: (w) => h.sql.query(`DELETE FROM "task" WHERE "id" = $1::uuid`, [w.taskId]),
    moved: (w) => h.sql.query(`UPDATE "task" SET "project_id" = NULL WHERE "id" = $1::uuid`, [w.taskId]),
  };
  for (const [how, leave] of Object.entries(leaves)) {
    const interrupted = await waiting(`interrupted-${how}`);
    await leave(interrupted);
    assert.equal((await interrupted.candidate()).state, 'PULL_REQUEST', 'nothing has cancelled it yet');
    await interrupted.assertClosed(`a ${how} task whose cancel was lost`);
    assert.equal((await interrupted.candidate()).state, 'CANCELLED');
    assert.equal((await h.job(interrupted.jobId)).state, 'CANCELLED');
  }
});

// ── §4.8: what Orbit leaves behind on GitHub ─────────────────────────────────────────────────────────────────────

type WaitingCandidate = Awaited<ReturnType<typeof candidateWaitingOnPullRequest>>;

/** GitHub says the pull request is behind main (J-T17): the child the Smart Catch-Up made of its candidate. */
async function caughtUp(h: Harness, door: PullRequestDoorService, w: WaitingCandidate) {
  w.scenario.checks = [{ name: 'PostgreSQL specs', required: true, status: 'COMPLETED', conclusion: 'SUCCESS' }];
  w.scenario.mergeStateStatus = 'BEHIND';
  await door.reread(w.prId);
  w.scenario.mergeStateStatus = 'BLOCKED';
  return h.prisma.projectLandingCandidate.findFirstOrThrow({ where: { catchUpFromId: w.c.candidateId } });
}

/** That child, prepared on the new main and judged: it waits for the owner. */
async function awaitingOwner(h: Harness, child: { id: string; ownerId: string; landingId: string }) {
  const [commitSha, treeSha] = [SHA(`child-${child.id}`), SHA(`child-tree-${child.id}`)];
  await h.prisma.projectIntegrationJob.updateMany({
    where: { landingId: child.landingId, kind: 'PREPARE_CANDIDATE' },
    data: { state: 'READY', testedSha: commitSha, testedTreeSha: treeSha, finishedAt: new Date() },
  });
  await h.prisma.projectLandingCandidate.update({
    where: { id: child.id },
    data: {
      state: 'AWAITING_OWNER', candidateCommitSha: commitSha, candidateTreeSha: treeSha,
      gateVerdict: 'PASS', gateSummary: 'Verified again on the moved main',
    },
  });
  await passedPlan(h, { candidateId: child.id, ownerId: child.ownerId, commitSha, treeSha });
  return { commitSha, treeSha };
}

/** What the door hears of after a commit is not waited for by whoever committed: a case waits for it here. */
async function until(done: () => Promise<boolean>, what: string): Promise<void> {
  for (const started = Date.now(); Date.now() - started < 20_000;) {
    if (await done()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`not within 20 s: ${what}`);
}

const APP_LOGIN = 'orbit-pr-fake';

test('(22) §7.4: a Smart Catch-Up goes on in the pull request its parent opened', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const candidates = landingCandidatesOf(h);
  const door = h.doorWith({ landingCandidates: candidates });
  const landingOf = (id: string) => h.prisma.projectLanding.findUniqueOrThrow({ where: { id } });
  const copies = () => h.github.calls.filter((call) => call.method === 'PATCH');
  const w = await candidateWaitingOnPullRequest(h, door, 'catch-up');
  const child = await caughtUp(h, door, w);

  // The pull request went to the child's landing with the child, so the parent's settling closes nothing.
  assert.equal((await w.candidate()).state, 'SUPERSEDED');
  const parentLanding = await landingOf(w.c.landingId);
  assert.ok(parentLanding.settledAt);
  assert.equal(child.pullRequestId, w.prId);
  assert.equal((await w.pr()).landingId, child.landingId);
  await door.reread(w.prId);
  assert.equal((await w.pr()).state, 'OPEN');
  assert.deepEqual([w.pull().state, w.pull().comments, h.github.deleted, copies()], ['OPEN', [], [], []]);
  const linked = await readLandingView(h.prisma as never, w.c.ownerId, parentLanding.sessionId);
  assert.equal(linked?.pullRequest?.number, w.pull().number, 'the parent\'s landing still links its pull request');

  // The child lands into it: the branch the pull request is on, leased on what Orbit pushed there.
  const { commitSha, treeSha } = await awaitingOwner(h, child);
  const approved = await candidates.approveCandidate({
    ownerId: w.c.ownerId, projectId: w.c.projectId, candidateId: child.id, actingSessionId: undefined, candidateTreeSha: treeSha, policyRevision: 1,
  });
  const [command] = await beatV2(h, w.c.ws.runnerId, true);
  assert.equal(command?.jobId, approved.landJobId);
  assert.deepEqual(
    [command.landVia, command.pullRequestOpen, command.landingRef, command.landingRefSha],
    ['PULL_REQUEST', true, w.command.landingRef, w.c.commitSha],
  );
  w.pull().headSha = commitSha;
  const answered = await applyIntegrationJobResult(h.prisma as never, {
    jobId: command.jobId, runnerId: w.c.ws.runnerId, ownerId: w.c.ownerId,
    body: { ...h.pullRequestResult(command, commitSha, treeSha), sourceSha: commitSha },
  });
  assert.deepEqual(answered.after?.pullRequestIds, [w.prId], 'the same pull request');

  // Its title and body are the child's now: its own verdict, and its own landing. Once per push, not per read.
  await door.advance([w.prId]);
  await door.reread(w.prId);
  assert.deepEqual(copies().map((call) => call.path), [`/repos/${w.c.ws.fullName}/pulls/${w.pull().number}`]);
  assert.equal(w.pull().title, 'Land 1 task into main: catch-up');
  assert.match(w.pull().body, /^Policy Agent verdict: Verified again on the moved main$/m);
  const childLanding = await landingOf(child.landingId);
  assert.ok(w.pull().body.includes(`Landing: https://orbit.example.test/sessions/${uuidToBase62(childLanding.sessionId)}`));

  // One pull request landed both, and its branch goes once it merged.
  w.scenario.mergeTree = () => treeSha;
  w.scenario.mergeStateStatus = 'CLEAN';
  await door.reread(w.prId);
  assert.equal((await h.job(command.jobId)).state, 'LANDED');
  assert.equal((await h.prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: child.id } })).state, 'LANDED');
  assert.equal((await w.pr()).state, 'MERGED');
  assert.equal(h.github.pulls.length, 1);
  assert.deepEqual(h.github.deleted, [w.branch]);
});

test('(23) §4.8: a landing that settles without its pull request closes it at once, says why, and deletes its branch', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const candidates = landingCandidatesOf(h);
  const door = h.doorWith({ landingCandidates: candidates });
  // Booted, the door hears of each settlement as it commits: nothing below asks it to read a pull request that settled.
  door.onApplicationBootstrap();
  t.after(() => door.onModuleDestroy());

  async function assertClosed(how: string, prId: string, says: string) {
    const row = () => h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: prId } });
    await until(async () => (await row()).state !== 'OPEN', `the pull request of ${how} closed`);
    const pr = await row();
    const pull = h.github.pulls.find((candidate) => candidate.number === pr.number)!;
    assert.deepEqual([pr.state, pr.closedBy, pr.condition, pr.mergedSha], ['CLOSED', APP_LOGIN, null, null], how);
    assert.ok(pr.closedAt && pr.observedAt, how);
    assert.equal(pull.state, 'CLOSED', how);
    assert.deepEqual(pull.comments, [`Closed by Orbit: ${says}`], how);
    assert.ok(h.github.deleted.includes(pull.head), `${how}: its branch is deleted`);
    return pr;
  }

  const stop = (w: WaitingCandidate, targetState: 'CANCELLED' | 'SUPERSEDED') => candidates.cancelOrSupersedeCandidate({
    ownerId: w.c.ownerId, candidateId: w.c.candidateId, targetState, reason: 'by the case',
  });
  const endings: Array<{ how: string; end: (w: WaitingCandidate) => Promise<unknown>; as: [state: string, failureCode: string | null]; says: string }> = [
    {
      how: 'a failed check', as: ['FAILED', 'CHECK_FAILED'], says: 'a check failed',
      end: (w) => {
        w.scenario.checks = [{ name: 'PostgreSQL specs', required: true, status: 'COMPLETED', conclusion: 'FAILURE' }];
        return door.reread(w.prId);
      },
    },
    {
      how: 'a head Orbit did not push', as: ['FAILED', 'PULL_REQUEST_HEAD_CHANGED'], says: 'its branch holds a commit Orbit did not push',
      end: (w) => {
        w.pull().headSha = SHA('somebody else\'s commit');
        return door.reread(w.prId);
      },
    },
    {
      how: 'main moving once too often', as: ['FAILED', 'TARGET_MOVED_EXHAUSTED'], says: 'main kept moving while Orbit was landing it',
      end: async (w) => {
        await h.prisma.projectLandingCandidate.update({ where: { id: w.c.candidateId }, data: { catchUpAttempt: MAX_TOTAL_CATCH_UP_LINEAGE } });
        w.scenario.checks = [{ name: 'PostgreSQL specs', required: true, status: 'COMPLETED', conclusion: 'SUCCESS' }];
        w.scenario.mergeStateStatus = 'BEHIND';
        return door.reread(w.prId);
      },
    },
    { how: 'a cancelled candidate', as: ['CANCELLED', null], says: 'the landing was cancelled', end: (w) => stop(w, 'CANCELLED') },
    { how: 'a superseded candidate', as: ['SUPERSEDED', null], says: 'a newer landing replaced it', end: (w) => stop(w, 'SUPERSEDED') },
    // A catch-up's child holds its parent's pull request, so that is what ends with it.
    {
      how: 'a declined candidate', as: ['DECLINED', null], says: 'the landing was declined',
      end: async (w) => {
        const child = await caughtUp(h, door, w);
        await awaitingOwner(h, child);
        return candidates.declineCandidate({ ownerId: w.c.ownerId, projectId: w.c.projectId, candidateId: child.id, actingSessionId: undefined });
      },
    },
    {
      how: 'a conflicting candidate', as: ['CONFLICT', null], says: 'the work conflicts with main',
      end: async (w) => {
        const child = await caughtUp(h, door, w);
        return candidates.onPrepareCompleted({ ownerId: w.c.ownerId, candidateId: child.id, outcome: 'CONFLICT', conflicts: ['src/a.ts'] });
      },
    },
  ];
  for (const { how, end, as, says } of endings) {
    const w = await candidateWaitingOnPullRequest(h, door, how.replace(/\W+/g, '-'));
    await end(w);
    const pr = await assertClosed(how, w.prId, says);
    const candidate = await h.prisma.projectLandingCandidate.findFirstOrThrow({ where: { landingId: pr.landingId! } });
    assert.deepEqual([candidate.state, candidate.failureCode], as, how);
    assert.equal(w.merges(), 0, how);
  }

  // A task's own landing: its merge called back, the pull request waits for the next attempt (J-T18). A task cancelled or
  // deleted has no next attempt, so it goes.
  const ownerId = await h.newOwner('task-ended');
  const taskEndings: Array<[how: string, end: (taskId: string) => Promise<unknown>, says: string]> = [
    ['a cancelled task', (taskId) => h.tasks.update(ownerId, taskId, { status: 'CANCELLED' } as never), 'the landing was cancelled'],
    ['a deleted task', (taskId) => h.tasks.remove(ownerId, taskId), 'the task was deleted'],
  ];
  for (const [how, end, says] of taskEndings) {
    const { prId, command, landing } = await waitingOnPullRequest(h, ownerId, how);
    const { promotionId } = await h.job(command.jobId);
    await h.promotions.cancel({ userId: ownerId }, landing.projectId, promotionId!);
    assert.equal((await h.job(command.jobId)).state, 'CANCELLED', how);
    await door.reread(prId);
    assert.equal((await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: prId } })).state, 'OPEN', how);
    await end(landing.taskId);
    await assertClosed(how, prId, says);
  }
});

test('(24) §4.8: a person\'s merge wins over the close, and the next re-read finishes what GitHub did not take', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const candidates = landingCandidatesOf(h);
  // Not booted: each read is one the case asks for.
  const door = h.doorWith({ landingCandidates: candidates });
  async function cancelled(label: string) {
    const w = await candidateWaitingOnPullRequest(h, door, label);
    await candidates.cancelOrSupersedeCandidate({ ownerId: w.c.ownerId, candidateId: w.c.candidateId, targetState: 'CANCELLED', reason: 'by the case' });
    assert.equal((await w.pr()).state, 'OPEN');
    return w;
  }
  const later = () => new Date(Date.now() + 3_600_000);
  const byAPerson = (pull: FakePull) => {
    Object.assign(pull, { state: 'MERGED', mergedBy: 'octo-reviewer', mergeCommit: { oid: SHA(`merge-${pull.number}`), tree: SHA('their tree') } });
  };

  // Merged before Orbit looks; or in the instant before the close, which GitHub refuses or answers as merged.
  const races: Array<[when: string, onClose: typeof h.github.onClose]> = [
    ['before', null],
    ['refused', (pull) => { byAPerson(pull); return 422; }],
    ['answered', byAPerson],
  ];
  for (const [when, onClose] of races) {
    const w = await cancelled(`merged-${when}`);
    if (!onClose) byAPerson(w.pull());
    h.github.onClose = onClose;
    await door.reread(w.prId);
    h.github.onClose = null;
    const pr = await w.pr();
    assert.deepEqual([pr.state, pr.mergedBy, pr.mergedSha, pr.closedAt], ['MERGED', 'octo-reviewer', SHA(`merge-${pr.number}`), null], when);
    assert.deepEqual(w.pull().comments, [], `${when}: nobody is told it was closed`);
    assert.ok(h.github.deleted.includes(w.branch), when);
  }

  // GitHub down for the close, refusing it, or down for the branch: open here until a re-read got both.
  const refused: Array<[what: string, down: RegExp | null, onClose: typeof h.github.onClose, left: string]> = [
    ['close', /^PATCH /, null, 'OPEN'],
    ['refusal', null, () => 422, 'OPEN'],
    ['branch', /^DELETE /, null, 'CLOSED'],
  ];
  for (const [what, down, onClose, left] of refused) {
    const w = await cancelled(`github-down-${what}`);
    const { observedAt } = await w.pr();
    Object.assign(h.github, { down, onClose });
    await door.reread(w.prId);
    Object.assign(h.github, { down: null, onClose: null });
    assert.equal(w.pull().state, left, what);
    assert.ok(!h.github.deleted.includes(w.branch), what);
    const waiting = await w.pr();
    assert.deepEqual([waiting.state, waiting.closedAt, waiting.observedAt], ['OPEN', null, observedAt], what);
    await door.tick(later());
    const pr = await w.pr();
    assert.deepEqual([pr.state, pr.closedBy, w.pull().state], ['CLOSED', APP_LOGIN, 'CLOSED'], what);
    assert.deepEqual(w.pull().comments, ['Closed by Orbit: the landing was cancelled'], `${what}: said once`);
    assert.ok(h.github.deleted.includes(w.branch), what);
  }

  // The comment is best-effort: without it, the pull request is closed all the same.
  const silent = await cancelled('github-down-comment');
  h.github.down = /\/comments$/;
  await door.reread(silent.prId);
  h.github.down = null;
  assert.deepEqual([(await silent.pr()).state, silent.pull().state, silent.pull().comments], ['CLOSED', 'CLOSED', []]);

  // Never numbered: the process died after GitHub opened the pull request, or before it asked.
  for (const opened of [true, false]) {
    const w = await cancelled(`unnumbered-${opened}`);
    const pull = w.pull();
    await h.prisma.githubPullRequest.update({ where: { id: w.prId }, data: { state: 'OPENING', number: null, url: null } });
    if (!opened) h.github.pulls.splice(h.github.pulls.indexOf(pull), 1);
    const known = h.github.pulls.length;
    await door.reread(w.prId);
    const pr = await w.pr();
    assert.deepEqual([pr.state, pr.number], ['CLOSED', opened ? pull.number : null]);
    assert.equal(pull.state, opened ? 'CLOSED' : 'OPEN');
    assert.equal(h.github.pulls.length, known, 'none is opened to be closed');
    assert.ok(h.github.deleted.includes(w.branch));
  }
});

test('(25) J-T14 answered as a stop: the landing branch of an attempt stopped after it pushed is deleted', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const candidates = landingCandidatesOf(h);
  const branchOf = (command: IntegrationJobCommand) => command.landingRef!.replace('refs/heads/', '');

  // Cancelled while its runner pushed: the runner's own route answers the stop, and nothing is left on GitHub.
  const { c, command } = await candidateLandings(h).landing('stopped-after-its-push', { hardGuardrails: [{ kind: 'REQUIRE_GITHUB_PR' }] }, 'PULL_REQUEST');
  await candidates.cancelOrSupersedeCandidate({ ownerId: c.ownerId, candidateId: c.candidateId, targetState: 'CANCELLED', reason: 'by the case' });
  assert.ok((await h.job(command.jobId)).cancelRequestedAt);
  const runners = Object.assign(Object.create(RunnerApiController.prototype), {
    prisma: h.prisma, logger: new Logger('PullRequestLandingSpec'), integrationJobs: h.relay, landingCandidates: candidates, pullRequestDoor: h.door,
  }) as RunnerApiController;
  const answer = await runners.integrationJobResult({ id: c.ws.runnerId, ownerId: c.ownerId }, command.jobId, {
    ...h.pullRequestResult(command, c.commitSha, c.treeSha), sourceSha: c.commitSha,
  });
  assert.equal(answer.state, 'CANCELLED');
  assert.equal((await h.job(command.jobId)).state, 'CANCELLED');
  assert.equal(await h.prisma.githubPullRequest.count({ where: { landingId: c.landingId } }), 0);
  assert.deepEqual([h.github.pulls, h.github.deleted], [[], [branchOf(command)]]);

  // A later attempt stopped the same way had updated an open pull request, which stays for the next one (J-T18).
  const ownerId = await h.newOwner('stopped-later');
  const w = await waitingOnPullRequest(h, ownerId, 'Stopped on its second attempt');
  w.scenario.checks = [{ name: 'PostgreSQL specs', required: true, status: 'COMPLETED', conclusion: 'SUCCESS' }];
  w.scenario.mergeStateStatus = 'BEHIND';
  await h.door.reread(w.prId);
  const [second] = await h.beat(w.cloud.runnerId, true);
  assert.equal(second?.landingRef, w.command.landingRef);
  const ref = {
    landingId: w.landing.landingId, headRef: second.landingRef!, githubRepoId: BigInt(w.cloud.repoId), installationId: BigInt(w.cloud.installationId),
  };
  await h.door.deleteAbandonedBranch({ ...ref, headRef: 'refs/heads/orbit/land/no-pull-request-is-on' });
  assert.equal(h.github.deleted.length, 1, 'an attempt under way may be pushing it');
  await h.prisma.$transaction((tx) => stopInFlightJob(tx, {
    projectId: w.landing.projectId, jobId: second.jobId, now: new Date(), cause: 'TASK_REOPEN',
  }));
  const stopped = await pushAgain(h, ownerId, w.cloud, second, SHA('the second attempt\'s head'));
  assert.equal(stopped.answer.state, 'CANCELLED');
  assert.deepEqual(stopped.after?.abandonedLandingRef, ref);
  await h.door.deleteAbandonedBranch(ref);
  assert.equal(h.github.deleted.length, 1, 'the open pull request is on it');
  // With neither, it goes.
  await h.prisma.githubPullRequest.update({ where: { id: w.prId }, data: { state: 'CLOSED' } });
  await h.door.deleteAbandonedBranch(ref);
  assert.deepEqual(h.github.deleted.slice(1), [branchOf(second)]);
});

test('(26) §4.8 for a session: its pull request is closed once the session is gone, moved or merged another way', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('session-gone');
  const cloud = await h.newWorkspace(ownerId, 'session-gone', { github: true });
  const elsewhere = await h.newWorkspace(ownerId, 'session-elsewhere', { github: true });
  h.github.granted.set(cloud.installationId, GRANTED);
  h.github.scenario(cloud.fullName).mergeStateStatus = 'BLOCKED';
  type Waiting = Awaited<ReturnType<typeof sessionWaitingOnPullRequest>>;
  const update = (s: Waiting, data: Parameters<typeof h.prisma.session.update>[0]['data']) => h.prisma.session.update({ where: { id: s.sessionId }, data });
  /** The session merged into `targetBranch` by a push of its own, after its pull request was opened. */
  const mergedInto = async (s: Waiting, targetBranch: string) => {
    await update(s, { mergeStatus: 'merged' });
    await h.prisma.sessionMergeReceipt.create({
      data: {
        ownerId, sessionId: s.sessionId, result: 'MERGED', sourceBranch: 'orbit/s', sourceSha: SHA('its source'), targetBranch,
        targetShaBefore: UPSTREAM_TIP, targetShaAfter: SHA('its merge'), recordedBy: 'RUNNER', idempotencyKey: `merged:${s.sessionId}`,
      },
    });
  };
  const unnumbered = async (s: Waiting) => {
    await h.prisma.githubPullRequest.update({ where: { id: s.prId }, data: { state: 'OPENING', number: null, url: null } });
    h.github.pulls.splice(h.github.pulls.findIndex((pull) => pull.number === s.number), 1);
  };
  const cases: Array<{ label: string; change: (s: Waiting) => Promise<unknown>; closed: string | null; mergeStatus: string | null }> = [
    { label: 'deleted', change: (s) => update(s, { deletedAt: new Date() }), closed: 'the session was deleted', mergeStatus: 'error' },
    {
      label: 'deleted before its pull request opened', closed: 'the session was deleted', mergeStatus: 'error',
      change: async (s) => { await unnumbered(s); await update(s, { deletedAt: new Date() }); },
    },
    {
      label: 'moved', closed: 'the session moved to another repository', mergeStatus: null,
      change: (s) => update(s, { workspaceId: elsewhere.workspaceId, assignedRunnerId: elsewhere.runnerId, mergeStatus: null }),
    },
    { label: 'merged into main', change: (s) => mergedInto(s, 'main'), closed: 'the work is already on main', mergeStatus: 'merged' },
    { label: 'merged into another branch', change: (s) => mergedInto(s, 'staging'), closed: null, mergeStatus: 'merged' },
    { label: 'failed to merge', change: (s) => update(s, { mergeStatus: 'error' }), closed: null, mergeStatus: 'error' },
    { label: 'merging again', change: (s) => update(s, { mergeStatus: 'pending' }), closed: null, mergeStatus: 'pending' },
  ];
  for (const { label, change, closed, mergeStatus } of cases) {
    const s = await sessionWaitingOnPullRequest(h, h.door, ownerId, cloud, label);
    const pull = h.github.pulls.find((row) => row.number === s.number)!;
    await change(s);
    await h.door.reread(s.prId);
    const pr = await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: s.prId } });
    const session = await h.prisma.session.findUniqueOrThrow({ where: { id: s.sessionId } });
    assert.equal(pr.state, closed ? 'CLOSED' : 'OPEN', label);
    assert.equal(session.mergeStatus, mergeStatus, label);
    assert.equal(h.github.deleted.includes(pull.head), closed !== null, label);
    if (pr.number !== null) assert.deepEqual(pull.comments, closed ? [`Closed by Orbit: ${closed}`] : [], label);
    // One restored from Trash says what became of its Merge, instead of waiting on a pull request that is gone.
    if (session.deletedAt) assert.equal(session.mergeError, 'Orbit closed this session\'s pull request: the session was deleted', label);
    if (label !== 'merging again') continue;
    // A person closes it while the session merges again: the push under way needs its branch.
    Object.assign(pull, { state: 'CLOSED', closedBy: 'octo-reviewer' });
    await h.door.reread(s.prId);
    assert.equal((await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: s.prId } })).state, 'CLOSED');
    assert.ok(!h.github.deleted.includes(pull.head));
  }
});

// ── §4.8: what a deploy cleans up (migration 2392) ───────────────────────────────────────────────────────────────

const MIGRATION_2392 = readFileSync(join(process.cwd(), 'prisma/migrations/2392_landing_leftovers_cleanup/migration.sql'), 'utf8');

/** The branches earlier cases left behind are not this one's: each has a GitHub of its own. */
async function noBranchLeft(h: Harness): Promise<void> {
  await h.sql.query(`UPDATE "github_pull_request" SET "head_branch_deleted_at" = now() WHERE "state" IN ('MERGED', 'CLOSED')`);
}

test('(27) an ended candidate\'s waiting job is cancelled and its landing settled, by the migration and by the reaper, and the re-read closes the pull request', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  await noBranchLeft(h);
  const candidates = landingCandidatesOf(h);
  // Not booted: what closes the pull requests below is the re-read, as after a deploy.
  const door = h.doorWith({ landingCandidates: candidates });
  const landingOf = (landingId: string) => h.prisma.projectLanding.findUniqueOrThrow({ where: { id: landingId } });
  /** The candidate ended by a write that forgot its job and its landing, as releases before this one could. */
  async function stranded(label: string, state: string) {
    const w = await candidateWaitingOnPullRequest(h, door, label);
    await ensureLandingSession(h.prisma as never, w.c.landingId);
    await h.sql.query(`UPDATE "project_landing_candidate" SET "state" = $2, "settled_at" = now() WHERE "id" = $1::uuid`, [w.c.candidateId, state]);
    assert.equal((await h.job(w.jobId)).state, 'PULL_REQUEST');
    assert.equal((await landingOf(w.c.landingId)).settledAt, null);
    return w;
  }
  async function assertEnded(w: WaitingCandidate, settledAs: string) {
    const [job, landing] = [await h.job(w.jobId), await landingOf(w.c.landingId)];
    assert.equal(job.state, 'CANCELLED');
    assert.ok(job.finishedAt);
    assert.equal(landing.settledAs, settledAs);
    assert.ok(landing.settledAt);
    const session = await h.prisma.session.findUniqueOrThrow({ where: { id: landing.sessionId } });
    assert.ok(session.finishedAt && session.completedAt, 'its LANDING session ended with it');
    assert.ok(Math.abs(session.finishedAt.getTime() - landing.settledAt.getTime()) < 1_000, 'at the same moment');
  }
  async function assertClosedByTick(prId: string, how: string) {
    await door.tick(new Date(Date.now() + 3_600_000));
    const pr = await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: prId } });
    const pull = h.github.pulls.find((row) => row.number === pr.number)!;
    assert.deepEqual([pr.state, pull.state], ['CLOSED', 'CLOSED'], how);
    assert.ok(h.github.deleted.includes(pull.head), `${how}: its branch is deleted`);
    assert.ok(pr.headBranchDeletedAt, `${how}: and recorded`);
  }

  const endings = [['FAILED', 'CANCELLED'], ['CONFLICT', 'CANCELLED'], ['SUPERSEDED', 'CANCELLED'], ['CANCELLED', 'CANCELLED'], ['DECLINED', 'DECLINED'], ['LANDED', 'LANDED']] as const;
  const left = [];
  for (const [state, settledAs] of endings) left.push({ state, settledAs, w: await stranded(`migrated-${state.toLowerCase()}`, state) });
  const live = await candidateWaitingOnPullRequest(h, door, 'migrated-live');

  // A task that ended while its merge waited, and whose merge was then called back: nothing ever settled its landing.
  const ownerId = await h.newOwner('ended-while-waiting');
  const taskEndings: Array<[how: string, end: (taskId: string) => Promise<unknown>, settledAs: string | null]> = [
    ['task cancelled', (taskId) => h.sql.query(`UPDATE "task" SET "status" = 'CANCELLED' WHERE "id" = $1::uuid`, [taskId]), 'CANCELLED'],
    ['task deleted', (taskId) => h.sql.query(`DELETE FROM "task" WHERE "id" = $1::uuid`, [taskId]), 'DELETED'],
    ['task moved', (taskId) => h.sql.query(`UPDATE "task" SET "project_id" = NULL WHERE "id" = $1::uuid`, [taskId]), 'CANCELLED'],
    ['task still wanted', async () => undefined, null],
  ];
  const tasksLeft = [];
  for (const [how, end, settledAs] of taskEndings) {
    const w = await waitingOnPullRequest(h, ownerId, how);
    const { promotionId } = await h.job(w.command.jobId);
    await end(w.landing.taskId);
    await h.promotions.cancel({ userId: ownerId }, w.landing.projectId, promotionId!);
    assert.equal((await landingOf(w.landing.landingId)).settledAt, null, how);
    tasksLeft.push({ how, settledAs, w });
  }
  // And one whose merge still waits: its attempt in flight speaks for it.
  const inFlight = await waitingOnPullRequest(h, ownerId, 'task cancelled in flight');
  await h.sql.query(`UPDATE "task" SET "status" = 'CANCELLED' WHERE "id" = $1::uuid`, [inFlight.landing.taskId]);

  await h.sql.query(MIGRATION_2392);
  const once = await h.prisma.projectLanding.findMany({ orderBy: { id: 'asc' } });
  await h.sql.query(MIGRATION_2392);
  assert.deepEqual(await h.prisma.projectLanding.findMany({ orderBy: { id: 'asc' } }), once, 'running it again changes nothing');

  for (const { state, settledAs, w } of left) {
    await assertEnded(w, settledAs);
    await assertClosedByTick(w.prId, state);
    assert.equal(w.merges(), 0, state);
  }
  for (const { how, settledAs, w } of tasksLeft) {
    assert.equal((await landingOf(w.landing.landingId)).settledAs, settledAs, how);
    if (settledAs) await assertClosedByTick(w.prId, how);
    else assert.equal((await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: w.prId } })).state, 'OPEN', how);
  }
  assert.equal((await h.job(inFlight.command.jobId)).state, 'PULL_REQUEST');
  assert.equal((await landingOf(inFlight.landing.landingId)).settledAt, null);
  const assertLive = async () => {
    assert.deepEqual([(await h.job(live.jobId)).state, (await live.pr()).state, live.pull().state], ['PULL_REQUEST', 'OPEN', 'OPEN']);
    assert.equal((await landingOf(live.c.landingId)).settledAt, null);
    assert.ok(!h.github.deleted.includes(live.branch));
  };
  await assertLive();

  // From here on the reaper does it, after the minute it leaves to whoever ended the candidate.
  const reaped = await stranded('reaped', 'FAILED');
  await candidates.reconcileCandidateJobs();
  assert.equal((await h.job(reaped.jobId)).state, 'PULL_REQUEST');
  await candidates.reconcileCandidateJobs(new Date(Date.now() + 120_000));
  await assertEnded(reaped, 'CANCELLED');
  const line = await h.prisma.projectIntegrationJobEvent.findFirstOrThrow({ where: { jobId: reaped.jobId, kind: 'CANCELLED' } });
  assert.equal(line.reason, 'The landing candidate is FAILED.');
  await assertClosedByTick(reaped.prId, 'reaped');
  await assertLive();
});

test('(28) the re-read deletes the branches merged and closed pull requests left, a batch at a time, and never one in use', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  await noBranchLeft(h);
  const ownerId = await h.newOwner('branches-left');
  const cloud = await h.newWorkspace(ownerId, 'branches-left', { github: true });
  h.github.granted.set(cloud.installationId, GRANTED);
  let number = 9_000;
  /** A pull request that is over, whose branch nothing recorded as deleted. */
  const over = async (state: 'MERGED' | 'CLOSED', key: string = randomUUID(), sessionId: string = key) => {
    const { id } = await h.prisma.githubPullRequest.create({
      data: {
        ownerId, workspaceId: cloud.workspaceId, githubRepoId: BigInt(cloud.repoId), installationId: BigInt(cloud.installationId), sessionId,
        baseRef: 'refs/heads/main', headRef: `refs/heads/orbit/land/${key}`, number: number++, state,
        ...(state === 'MERGED' ? { mergedSha: SHA(key), mergedAt: new Date() } : { closedBy: 'octo-reviewer', closedAt: new Date() }),
      },
      select: { id: true },
    });
    return { id, branch: `orbit/land/${key}` };
  };
  const deletedAt = async (row: { id: string }) => (await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: row.id } })).headBranchDeletedAt;
  const at = new Date();

  // In use: an open pull request on the same branch, a Merge under way, a landing handed the branch.
  const open = await over('CLOSED');
  await h.prisma.githubPullRequest.create({
    data: {
      ownerId, workspaceId: cloud.workspaceId, githubRepoId: BigInt(cloud.repoId), installationId: BigInt(cloud.installationId), sessionId: randomUUID(),
      baseRef: 'refs/heads/main', headRef: `refs/heads/${open.branch}`, number: number++, state: 'OPEN', observedAt: new Date(Date.now() + 86_400_000),
    },
  });
  const merging = randomUUID();
  await h.prisma.session.create({
    data: {
      id: merging, ownerId, creatorId: ownerId, workspaceId: cloud.workspaceId, assignedRunnerId: cloud.runnerId,
      title: 'merges again', prompt: 'do it', turnState: null, mergeStatus: 'pending', mergeTarget: 'main',
    },
  });
  const pending = await over('CLOSED', merging);
  const waiting = await waitingOnPullRequest(h, ownerId, 'branches-left-in-flight');
  const inFlight = await over('CLOSED', waiting.command.landingRef!.replace('refs/heads/orbit/land/', ''));
  await h.prisma.githubPullRequest.update({ where: { id: inFlight.id }, data: { githubRepoId: BigInt(cloud.repoId) } });
  const inUse = [open, pending, inFlight];

  // Gone from GitHub already, and more than one tick takes.
  const gone = await over('MERGED');
  const rows = [];
  for (let i = 0; i < BRANCH_CLEANUP_BATCH; i += 1) rows.push(await over(i % 2 ? 'MERGED' : 'CLOSED'));
  h.github.branches.set(cloud.fullName, [...inUse, ...rows].map((row) => row.branch));

  await h.door.tick(at);
  const taken = BRANCH_CLEANUP_BATCH - inUse.length - 1;
  assert.equal(h.github.deleted.length, taken, 'a tick takes one batch, oldest first');
  assert.ok(await deletedAt(gone), 'a branch GitHub no longer has is recorded as gone');
  assert.ok(await deletedAt(rows[0]!));
  assert.equal(await deletedAt(rows[taken]!), null);

  // GitHub refuses one tick; the rest wait an hour, and those in use never go.
  h.github.down = /^DELETE /;
  await h.door.tick(at);
  h.github.down = null;
  assert.equal(h.github.deleted.length, taken);
  const asked = h.github.calls.length;
  await h.door.tick(new Date(at.getTime() + BRANCH_CLEANUP_RETRY_MS - 1));
  assert.ok(!h.github.calls.slice(asked).some((call) => call.method === 'DELETE'), 'not asked again within the hour');
  await h.door.tick(new Date(at.getTime() + BRANCH_CLEANUP_RETRY_MS));
  assert.deepEqual([...h.github.deleted].sort(), rows.map((row) => row.branch).sort());
  for (const row of rows) assert.ok(await deletedAt(row));
  for (const row of inUse) assert.equal(await deletedAt(row), null);
  assert.deepEqual(h.github.branches.get(cloud.fullName), inUse.map((row) => row.branch));

  // Free again once what used it is over.
  await h.prisma.session.update({ where: { id: merging }, data: { mergeStatus: 'error' } });
  await h.door.tick(new Date(at.getTime() + 2 * BRANCH_CLEANUP_RETRY_MS));
  assert.ok(await deletedAt(pending));
  assert.ok(h.github.deleted.includes(pending.branch));

  // The three endings the door sees itself record it at once.
  const merged = await waitingOnPullRequest(h, ownerId, 'branch-gone-merged');
  Object.assign(h.github.pulls.find((row) => row.number === merged.number)!, {
    state: 'MERGED', mergedBy: 'octo-reviewer', mergeCommit: { oid: SHA('their merge'), tree: SHA('branch-gone-merged-tree') },
  });
  await h.door.reread(merged.prId);
  const closed = await waitingOnPullRequest(h, ownerId, 'branch-gone-closed');
  Object.assign(h.github.pulls.find((row) => row.number === closed.number)!, { state: 'CLOSED', closedBy: 'octo-reviewer' });
  await h.door.reread(closed.prId);
  const kept = await waitingOnPullRequest(h, ownerId, 'branch-not-gone');
  Object.assign(h.github.pulls.find((row) => row.number === kept.number)!, { state: 'CLOSED', closedBy: 'octo-reviewer' });
  h.github.down = /^DELETE /;
  await h.door.reread(kept.prId);
  h.github.down = null;
  const read = async (id: string) => {
    const pr = await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id } });
    return [pr.state, pr.headBranchDeletedAt !== null];
  };
  assert.deepEqual([await read(merged.prId), await read(closed.prId), await read(kept.prId)], [['MERGED', true], ['CLOSED', true], ['CLOSED', false]]);
});

test('(29) the leading process sweeps the landing branches nothing uses, once, and leaves every one in use', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  await noBranchLeft(h);
  const ownerId = await h.newOwner('sweep');
  const w = await waitingOnPullRequest(h, ownerId, 'sweep-open-pull-request');
  const { cloud } = w;
  const at = (key: string) => `orbit/land/${key}`;
  const session = async (mergeStatus: string) => {
    const id = randomUUID();
    await h.prisma.session.create({
      data: {
        id, ownerId, creatorId: ownerId, workspaceId: cloud.workspaceId, assignedRunnerId: cloud.runnerId,
        title: mergeStatus, prompt: 'do it', turnState: null, mergeStatus, mergeTarget: 'main',
      },
    });
    return at(id);
  };
  /** A landing of its own whose job is in `state`, on a branch named after its landing session. */
  const landingIn = async (label: string, state: 'QUEUED' | 'RUNNING' | 'PULL_REQUEST' | 'CANCELLED') => {
    const other = await waitingOnPullRequest(h, ownerId, label);
    // Only the job speaks for it: its pull request is another case's.
    await h.prisma.githubPullRequest.update({ where: { id: other.prId }, data: { state: 'CLOSED', headBranchDeletedAt: new Date() } });
    h.github.pulls.find((row) => row.number === other.number)!.state = 'CLOSED';
    if (state !== 'PULL_REQUEST') {
      await h.prisma.projectIntegrationJob.update({
        where: { id: other.command.jobId },
        data: { state, ...(state === 'QUEUED' ? { landingRef: null } : {}), ...(state === 'CANCELLED' ? { finishedAt: new Date() } : {}) },
      });
    }
    return other.command.landingRef!.replace('refs/heads/', '');
  };
  const used = [
    w.command.landingRef!.replace('refs/heads/', ''),
    await landingIn('sweep-queued', 'QUEUED'),
    await landingIn('sweep-running', 'RUNNING'),
    await landingIn('sweep-waiting', 'PULL_REQUEST'),
    await session('pending'),
    await session('pull_request'),
  ];
  // Another Orbit's: an open pull request on GitHub that has no row here.
  const foreign = at(randomUUID());
  h.github.pulls.push({
    number: 8_001, head: foreign, base: 'main', headSha: SHA('foreign'), title: '', body: '', state: 'OPEN', mergedBy: null, mergeCommit: null, comments: [],
  });
  const untracked = [
    at(randomUUID()), at('not-a-uuid'), await session('merged'), await session('error'), await landingIn('sweep-stopped', 'CANCELLED'),
  ];
  const others = ['main', 'orbit/landscape', 'orbit/candidate/1'];
  h.github.branches.set(cloud.fullName, [...others, ...used, foreign, ...untracked]);

  let leads = false;
  const door = h.doorWith({ leader: { leads: () => leads } });
  t.mock.timers.enable({ apis: ['setInterval'] });
  door.onApplicationBootstrap();
  const listed = () => h.github.calls.filter((call) => call.path === `/repos/${cloud.fullName}/git/matching-refs/heads/orbit/land/`).length;
  t.mock.timers.tick(REREAD_TICK_MS);
  await (door as unknown as { sweeping?: Promise<unknown> }).sweeping;
  assert.equal(listed(), 0, 'a process that does not lead sweeps nothing');
  leads = true;
  t.mock.timers.tick(REREAD_TICK_MS);
  await until(async () => h.github.branches.get(cloud.fullName)!.length === others.length + used.length + 1, 'the untracked branches deleted');
  t.mock.timers.tick(REREAD_TICK_MS);
  await door.onModuleDestroy();
  t.mock.timers.reset();
  assert.equal(listed(), 1, 'once per process');
  assert.deepEqual(h.github.branches.get(cloud.fullName), [...others, ...used, foreign]);
  assert.deepEqual([...h.github.deleted].sort(), [...untracked].sort());

  // A repository GitHub refuses does not keep the next from being swept, and nothing is thrown.
  h.github.down = /matching-refs/;
  await h.door.sweepUntrackedBranches();
  h.github.down = null;
  h.github.branches.get(cloud.fullName)!.push(untracked[0]!);
  await h.door.sweepUntrackedBranches();
  assert.deepEqual(h.github.branches.get(cloud.fullName), [...others, ...used, foreign]);
});

test('J-T16 and W4–W6: a failing required check goes back to the task\'s session with its log, and its fix updates the same pull request', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('red-check');
  const w = await waitingOnPullRequest(h, ownerId, 'Add the landing timeline');
  // W4 hands a failure to the task's own work session when its DONE ended it.
  const work = await h.prisma.session.findFirstOrThrow({ where: { taskId: w.landing.taskId } });
  await h.prisma.session.update({ where: { id: work.id }, data: { endReason: 'task_done' } });

  h.github.logs.set(9001, ACTIONS_LOG);
  w.scenario.checks = [
    { name: 'PostgreSQL specs', required: true, status: 'COMPLETED', conclusion: 'FAILURE', jobId: 9001 },
    { name: 'lint', required: true, status: 'COMPLETED', conclusion: 'SUCCESS' },
  ];
  await h.door.reread(w.prId);

  // J-T16: CHECK_FAILED, the GitHub check and its log kept in the job's checks; nothing merged; the pull request open.
  const failed = await h.job(w.command.jobId);
  assert.equal(failed.state, 'CHECK_FAILED');
  assert.ok(failed.finishedAt);
  const checks = failed.checks as unknown as IntegrationCheckResult[];
  const github = checks.find((check) => check.name === 'GITHUB_CHECK');
  assert.ok(github, `the GitHub check is in the job's checks: ${JSON.stringify(checks.map((check) => check.name))}`);
  assert.equal(github.command, 'PostgreSQL specs');
  assert.equal(github.github?.pullRequest.number, w.number);
  assert.equal(github.github?.headSha, w.head);
  assert.equal(github.github?.conclusion, 'failure');
  assert.match(github.outputTail, /AssertionError: expected LANDED, got PULL_REQUEST/);
  assert.doesNotMatch(github.outputTail, /ghp_abcdefghijklmnopqrstuvwxyz0123456789/, 'the log is redacted before it is stored');
  assert.ok(!h.github.calls.some((call) => call.method === 'PUT'), 'nothing was merged');
  const pr = await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: w.prId } });
  assert.equal(pr.state, 'OPEN');
  assert.equal(pr.condition, 'CHECK_FAILED');
  const line = await h.prisma.projectIntegrationJobEvent.findFirst({ where: { jobId: w.command.jobId, kind: 'PULL_REQUEST', text: { startsWith: 'Required check' } } });
  assert.equal(line?.text, `Required check "PostgreSQL specs" failed on pull request #${w.number}`);

  // W4/W5: the item is the task's own work session's.
  const item = await h.prisma.projectOpenItem.findFirstOrThrow({ where: { integrationJobId: w.command.jobId } });
  assert.equal(item.kind, 'INTEGRATION_CHECK_FAILED');
  assert.equal(item.state, 'OPEN');
  assert.equal(item.workSessionId, work.id, 'W4 hands a GitHub check failure to the session that wrote the work');
  // W6's pull request text, from the rows the failure wrote.
  const facts = await readLandingFixFacts(h.prisma as never, { integrationJobId: w.command.jobId, title: item.title, payload: item.payload });
  assert.ok(facts);
  const turn = landingFixMessage(facts);
  assert.match(turn, new RegExp(`The required check "PostgreSQL specs" failed on pull request #${w.number} \\(${w.head.slice(0, 7)}\\):`));
  assert.match(turn, /AssertionError: expected LANDED, got PULL_REQUEST/);
  assert.match(turn, /Full log: https:\/\/github\.com\/.+\/actions\/runs\/1\/job\/9001/);
  assert.match(turn, new RegExp(`main is unchanged, and pull request #${w.number} stays open`));
  assert.match(turn, new RegExp(`Orbit updates pull request #${w.number} with your commit`));

  // The fix: W7 on a MAIN line supersedes the failed candidate with one for the new commit, in the same round.
  const fixedTip = SHA('the fixed tip');
  const candidate = await h.prisma.$transaction(async (tx) => {
    const codebase = await tx.projectCodebase.findFirstOrThrow({
      where: { projectId: w.landing.projectId }, select: { id: true, canonicalRepoUrl: true, integrationRef: true, upstreamRef: true },
    });
    await supersedeLiveCandidates(tx, w.landing.projectId, `refs/heads/${work.branch}`);
    return queueTaskBranchCandidate(tx, {
      ownerId, projectId: w.landing.projectId, taskId: w.landing.taskId, codebase,
      session: { id: work.id, branch: work.branch!, runnerId: w.cloud.runnerId },
    });
  });
  assert.ok(candidate);
  const [check] = await h.beat(w.cloud.runnerId, true);
  assert.equal(check?.kind, 'CHECK_PROMOTION');
  await applyIntegrationJobResult(h.prisma as never, {
    jobId: check.jobId, runnerId: w.cloud.runnerId, ownerId,
    body: {
      claimGeneration: check.claimGeneration, leaseOwner: check.leaseOwner, state: 'READY', phase: 'CHECK',
      sourceSha: fixedTip, targetShaBefore: UPSTREAM_TIP, upstreamSha: UPSTREAM_TIP, testedSha: SHA('fixed tested'),
      testedTreeSha: SHA('fixed tree'), aheadOfUpstream: 2, filesChanged: 1, checks: [GREEN_CHECK],
    },
  });
  await h.promotions.confirm({ userId: ownerId }, w.landing.projectId, candidate.promotionId, fixedTip);
  const [land] = await h.beat(w.cloud.runnerId, true);
  assert.equal(land?.kind, 'LAND_PROMOTION');
  assert.equal(land.pullRequestOpen, true, 'the fix is handed the open pull request');
  assert.equal(land.landingRef, w.command.landingRef, 'and the same landing branch');
  assert.equal(land.landingRefSha, w.head, 'leased on the head Orbit pushed before');
  const fixedHead = SHA('the fixed head');
  const again = await pushAgain(h, ownerId, w.cloud, land, fixedHead, fixedTip);
  assert.deepEqual(again.after?.pullRequestIds, [w.prId], 'the same pull request');
  const updated = await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: w.prId } });
  assert.equal(updated.headSha, fixedHead);
  assert.equal(updated.condition, null, 'what GitHub said about the old head no longer holds');

  // GitHub runs the checks again on the new head; they pass, and the same pull request merges.
  w.scenario.checks = [
    { name: 'PostgreSQL specs', required: true, status: 'COMPLETED', conclusion: 'SUCCESS', jobId: 9002 },
    { name: 'lint', required: true, status: 'COMPLETED', conclusion: 'SUCCESS' },
  ];
  w.scenario.mergeStateStatus = 'CLEAN';
  w.scenario.baseSha = UPSTREAM_TIP;
  w.scenario.mergeTree = () => SHA(`tree-of-${fixedHead}`);
  await h.door.advance(again.after!.pullRequestIds!);
  const landed = await h.job(land.jobId);
  assert.equal(landed.state, 'LANDED');
  assert.equal(landed.pullRequestId, w.prId);
  assert.equal(h.github.calls.filter((call) => call.method === 'POST' && call.path === `/repos/${w.cloud.fullName}/pulls`).length, 1,
    'one pull request was opened, and the fix updated it');
  const copies = h.github.calls.filter((call) => call.method === 'PATCH');
  assert.deepEqual(copies.map((call) => call.path), [`/repos/${w.cloud.fullName}/pulls/${w.number}`], 'its title and body once, for the new head');
  assert.equal((copies[0]!.body as { title?: string }).title, 'Add the landing timeline');
  assert.deepEqual(h.github.calls.find((call) => call.method === 'PUT')?.body, { sha: fixedHead, merge_method: 'rebase' });
  assert.equal((await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: w.prId } })).state, 'MERGED');
});

test('J-T17: a pull request behind main catches up into the same pull request, uncounted; a merge refused for a moved base counts', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('moved');
  const w = await waitingOnPullRequest(h, ownerId, 'Catch up with main');
  const promotionId = (await h.job(w.command.jobId)).promotionId!;

  // Three catch-ups in a row: each ends its attempt TARGET_MOVED and queues the next under the same confirmation.
  let command = w.command;
  for (let round = 1; round <= 3; round += 1) {
    w.scenario.checks = [{ name: 'PostgreSQL specs', required: true, status: 'COMPLETED', conclusion: 'SUCCESS' }];
    w.scenario.mergeStateStatus = 'BEHIND';
    await h.door.reread(w.prId);
    const moved = await h.job(command.jobId);
    assert.equal(moved.state, 'ERROR', `catch-up ${round}`);
    assert.equal(moved.errorCode, 'TARGET_MOVED');
    assert.equal((moved.errorDetail as { pullRequestCatchUp?: boolean }).pullRequestCatchUp, true);
    const items = await h.prisma.projectOpenItem.findMany({ where: { integrationJobId: command.jobId }, select: { kind: true, title: true, payload: true } });
    assert.deepEqual(items, [], 'a catch-up asks nobody for anything');
    const promotion = await h.prisma.projectPromotion.findUniqueOrThrow({ where: { id: promotionId } });
    assert.equal(promotion.state, 'CONFIRMED', `catch-up ${round} is not one of J-T13's three`);
    const line = await h.prisma.projectIntegrationJobEvent.findFirst({ where: { jobId: command.jobId, kind: 'NEXT_GENERATION' } });
    assert.match(String(line?.text), /catching up with main/);
    assert.equal((await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: w.prId } })).state, 'OPEN');
    const [following] = await h.beat(w.cloud.runnerId, true);
    assert.equal(following?.kind, 'LAND_PROMOTION');
    assert.equal(following.jobId, promotion.landJobId);
    assert.equal(following.pullRequestOpen, true);
    assert.equal(following.landingRef, w.command.landingRef, 'the next generation pushes to the same landing branch');
    const answered = await pushAgain(h, ownerId, w.cloud, following, SHA(`caught-up-${round}`));
    assert.deepEqual(answered.after?.pullRequestIds, [w.prId]);
    command = following;
  }

  // A merge GitHub refuses because main moved counts: the third in a row blocks the candidate.
  for (let refused = 1; refused <= 3; refused += 1) {
    w.scenario.mergeStateStatus = 'CLEAN';
    w.scenario.baseSha = UPSTREAM_TIP;
    w.scenario.baseModified = true;
    await h.door.reread(w.prId);
    const ended = await h.job(command.jobId);
    assert.equal(ended.state, 'ERROR', `refused merge ${refused}`);
    assert.equal(ended.errorCode, 'TARGET_MOVED');
    assert.equal((ended.errorDetail as { pullRequestMergeRefused?: boolean }).pullRequestMergeRefused, true);
    const promotion = await h.prisma.projectPromotion.findUniqueOrThrow({ where: { id: promotionId } });
    if (refused < 3) {
      assert.equal(promotion.state, 'CONFIRMED');
      const [following] = await h.beat(w.cloud.runnerId, true);
      assert.equal(following?.pullRequestOpen, true);
      await pushAgain(h, ownerId, w.cloud, following, SHA(`after-refusal-${refused}`));
      command = following;
    } else {
      assert.equal(promotion.state, 'BLOCKED', 'the third refused merge in a row blocks the candidate (J-T13)');
      assert.equal(await h.prisma.projectOpenItem.count({ where: { integrationJobId: command.jobId, kind: 'INTEGRATION_ERROR' } }), 1);
    }
  }
});

test('J-T19 and J-T20: a pull request closed on GitHub, and one whose head Orbit did not push', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('closed');

  const closed = await waitingOnPullRequest(h, ownerId, 'Closed on GitHub');
  const pull = h.github.pulls.find((row) => row.number === closed.number)!;
  pull.state = 'CLOSED';
  pull.closedBy = 'octo-reviewer';
  await h.door.reread(closed.prId);
  const ended = await h.job(closed.command.jobId);
  assert.equal(ended.state, 'ERROR');
  assert.equal(ended.errorCode, 'PULL_REQUEST_CLOSED');
  assert.match(String((ended.errorDetail as { message?: string }).message), new RegExp(`@octo-reviewer closed pull request #${closed.number} without merging it`));
  const closedRow = await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: closed.prId } });
  assert.equal(closedRow.state, 'CLOSED');
  assert.equal(closedRow.closedBy, 'octo-reviewer');
  assert.deepEqual(h.github.deleted, [closed.command.landingRef!.replace('refs/heads/', '')], 'its branch is deleted (§4.8)');
  const closedItem = await h.prisma.projectOpenItem.findFirstOrThrow({ where: { integrationJobId: closed.command.jobId } });
  assert.equal(closedItem.kind, 'INTEGRATION_ERROR');
  assert.equal((closedItem.payload as { errorCode?: string }).errorCode, 'PULL_REQUEST_CLOSED');

  const foreign = await waitingOnPullRequest(h, ownerId, 'Somebody pushed the landing branch');
  h.github.pulls.find((row) => row.number === foreign.number)!.headSha = SHA('a commit Orbit never checked');
  foreign.scenario.mergeStateStatus = 'CLEAN';
  foreign.scenario.checks = [{ name: 'PostgreSQL specs', required: true, status: 'COMPLETED', conclusion: 'SUCCESS' }];
  await h.door.reread(foreign.prId);
  const changed = await h.job(foreign.command.jobId);
  assert.equal(changed.state, 'ERROR');
  assert.equal(changed.errorCode, 'PULL_REQUEST_HEAD_CHANGED');
  assert.equal((changed.errorDetail as { foundSha?: string }).foundSha, SHA('a commit Orbit never checked'));
  assert.ok(!h.github.calls.some((call) => call.method === 'PUT'), 'Orbit merges only what it pushed');
  assert.equal(h.github.deleted.length, 1, 'the landing has not settled: this pull request and its branch stay');

  // Closed on GitHub while the next attempt is under way, which pushes the same branch: the branch is left to it.
  const again = await waitingOnPullRequest(h, ownerId, 'Closed between two attempts');
  again.scenario.checks = [{ name: 'PostgreSQL specs', required: true, status: 'COMPLETED', conclusion: 'SUCCESS' }];
  again.scenario.mergeStateStatus = 'BEHIND';
  await h.door.reread(again.prId);
  assert.equal(await h.prisma.projectIntegrationJob.count({ where: { landingId: again.landing.landingId, state: 'QUEUED' } }), 1);
  Object.assign(h.github.pulls.find((row) => row.number === again.number)!, { state: 'CLOSED', closedBy: 'octo-reviewer' });
  await h.door.reread(again.prId);
  assert.equal((await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: again.prId } })).state, 'CLOSED');
  assert.equal(h.github.deleted.length, 1);
  assert.equal((await h.prisma.projectOpenItem.findFirstOrThrow({ where: { integrationJobId: foreign.command.jobId } })).kind, 'INTEGRATION_ERROR');
});

test('A required review: the landing waits for it with the link, the owner is told once, and the approval merges it', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('review');
  const told: Array<{ ownerId: string; title: string; message: string; url?: string }> = [];
  const door = h.doorWith({ push: { notifyOwner: async (owner: string, input: { title: string; message: string; url?: string }) => { told.push({ ownerId: owner, ...input }); return { delivered: true, devices: 1 }; } } });
  const w = await waitingOnPullRequest(h, ownerId, 'Wait for the owner\'s review');
  w.scenario.checks = [{ name: 'PostgreSQL specs', required: true, status: 'COMPLETED', conclusion: 'SUCCESS' }];
  w.scenario.reviewDecision = 'REVIEW_REQUIRED';
  w.scenario.mergeStateStatus = 'BLOCKED';
  await door.reread(w.prId);
  await door.reread(w.prId);
  await door.tick(new Date(Date.now() + 3_600_000));

  const [waiting] = await readInFlightJobs(h.prisma as never, w.landing.projectId, w.command.jobId);
  assert.equal(waiting?.state, 'PULL_REQUEST');
  assert.equal(waiting.blockingReason?.code, 'WAITING_FOR_REVIEW');
  assert.equal(waiting.blockingReason?.summary, `Waiting for review on pull request #${w.number}`);
  assert.equal(waiting.pullRequest?.url, `https://github.com/${w.cloud.fullName}/pull/${w.number}`);
  assert.equal(waiting.pullRequest?.condition, 'REVIEW_REQUIRED');
  const landingSession = await h.prisma.projectLanding.findUniqueOrThrow({ where: { id: w.landing.landingId } });
  const view = await readLandingView(h.prisma as never, ownerId, landingSession.sessionId);
  assert.equal(view?.pullRequest?.url, `https://github.com/${w.cloud.fullName}/pull/${w.number}`);
  assert.deepEqual(told, [{
    ownerId, title: 'Waiting for review', message: `Pull request #${w.number} is waiting for review`, priority: 'normal',
    url: `https://github.com/${w.cloud.fullName}/pull/${w.number}`,
  }], 'the owner is told once, with the link');
  assert.ok((await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: w.prId } })).reviewAnnouncedAt);
  const line = await h.prisma.projectIntegrationJobEvent.findFirst({ where: { jobId: w.command.jobId, kind: 'PULL_REQUEST', text: { startsWith: 'Waiting for review' } } });
  assert.equal(line?.text, `Waiting for review on pull request #${w.number}`);
  assert.ok(!h.github.calls.some((call) => call.method === 'PUT'), 'nothing merges before the review');

  // Approved: merged and landed.
  w.scenario.reviewDecision = 'APPROVED';
  w.scenario.mergeStateStatus = 'CLEAN';
  w.scenario.baseSha = UPSTREAM_TIP;
  w.scenario.mergeTree = () => SHA('Wait for the owner\'s review-tree');
  await door.reread(w.prId);
  assert.equal((await h.job(w.command.jobId)).state, 'LANDED');
  assert.equal(told.length, 1);
});

/** A session whose Merge into main waits on the pull request `door` opened for it. */
async function sessionWaitingOnPullRequest(
  h: Harness, door: PullRequestDoorService, ownerId: string, cloud: { workspaceId: string; runnerId: string }, label: string,
) {
  const sessionId = randomUUID();
  await h.prisma.session.create({
    data: {
      id: sessionId, ownerId, creatorId: ownerId, workspaceId: cloud.workspaceId, assignedRunnerId: cloud.runnerId,
      title: label, prompt: 'do it', branch: `orbit/s-${sessionId.slice(0, 6)}`, isolationStatus: 'worktree',
      turnState: null, mergeStatus: 'pending', mergeOperationId: randomUUID(), mergeTarget: 'main',
    },
  });
  const head = SHA(`${label}-head-1`);
  h.github.pushed.set(`orbit/land/${sessionId}`, head);
  const prId = await h.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "session" WHERE id = ${sessionId}::uuid FOR UPDATE`;
    return recordSessionMergePullRequest(tx as never, {
      sessionId, current: { ownerId, taskId: null, mergeCheckpointId: null, mergeRecoveryAction: null }, modern: true,
      dto: { operationId: randomUUID(), leaseOwner: 'x', status: 'pull_request', sourceSha: SHA(`${label}-source`), pushedSha: head, rebaseBaseSha: UPSTREAM_TIP, targetBranch: 'main' },
    });
  });
  await door.advance([prId]);
  return { sessionId, prId, head, number: (await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: prId } })).number! };
}

test('a session\'s Merge queued with one commit, landed through a pull request, leaves the branch\'s later commits to merge', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('session-pinned');
  const cloud = await h.newWorkspace(ownerId, 'session-pinned', { github: true });
  const s = await sessionWaitingOnPullRequest(h, h.door, ownerId, cloud, 'Waited its turn');
  await h.prisma.session.update({
    where: { id: s.sessionId },
    data: { mergePinnedSha: SHA('Waited its turn-source'), branchSha: SHA('a later commit'), baseSha: UPSTREAM_TIP },
  });
  const scenario = h.github.scenario(cloud.fullName);
  scenario.mergeStateStatus = 'CLEAN';
  scenario.baseSha = UPSTREAM_TIP;
  scenario.mergeTree = () => SHA('pinned-tree');
  await h.door.reread(s.prId);
  const session = await h.prisma.session.findUniqueOrThrow({ where: { id: s.sessionId } });
  assert.equal(session.mergeStatus, 'merged');
  assert.equal(session.mergedSourceSha, SHA('Waited its turn-source'));
  assert.equal(session.branchMerged, false, 'the later commit is not in the target');
  assert.equal(session.baseSha, UPSTREAM_TIP);
});

test('§4.6 under D5: a session\'s Merge whose check fails is handed the log as a turn that merges again, at most twice; a moved target merges again; closed is an error', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const ownerId = await h.newOwner('session-fix');
  const cloud = await h.newWorkspace(ownerId, 'session-fix', { github: true });
  const turns: Array<{ sessionId: string; clientTurnId: string; content: string }> = [];
  const mergedAgain: Array<{ sessionId: string; pullRequestId: string; target: string }> = [];
  const sessions = {
    // The real createTurn writes the turn and calls the hook in its transaction; this one does the same two writes.
    createTurn: async (_owner: string, sessionId: string, dto: { clientTurnId: string; content: string }, opts: { participateSendTransaction?: (tx: never) => Promise<void> }) => {
      await h.prisma.$transaction(async (tx) => {
        await opts.participateSendTransaction?.(tx as never);
        const seq = await tx.conversationTurn.count({ where: { sessionId } });
        await tx.conversationTurn.create({ data: { sessionId, seq: seq + 1, clientTurnId: dto.clientTurnId, content: dto.content } as never });
      });
      turns.push({ sessionId, clientTurnId: dto.clientTurnId, content: dto.content });
    },
    mergeAgainForPullRequest: async (sessionId: string, pullRequestId: string, target: string) => {
      mergedAgain.push({ sessionId, pullRequestId, target });
      return 'QUEUED';
    },
  };
  const door = h.doorWith({ sessions });
  const sessionWaiting = (label: string) => sessionWaitingOnPullRequest(h, door, ownerId, cloud, label);
  /** The merge again after the fix turn: the runner pushed `head` to the same landing branch. */
  async function mergedWith(s: { sessionId: string; prId: string }, head: string) {
    h.github.pushed.set(`orbit/land/${s.sessionId}`, head);
    const pull = h.github.pulls.find((row) => row.head === `orbit/land/${s.sessionId}`)!;
    pull.headSha = head;
    await h.prisma.session.update({ where: { id: s.sessionId }, data: { mergeStatus: 'pending', mergeAfterTurnAt: null } });
    await h.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "session" WHERE id = ${s.sessionId}::uuid FOR UPDATE`;
      return recordSessionMergePullRequest(tx as never, {
        sessionId: s.sessionId, current: { ownerId, taskId: null, mergeCheckpointId: null, mergeRecoveryAction: null }, modern: true,
        dto: { operationId: randomUUID(), leaseOwner: 'x', status: 'pull_request', sourceSha: SHA(`${head}-source`), pushedSha: head, rebaseBaseSha: UPSTREAM_TIP, targetBranch: 'main' },
      });
    });
  }

  const s = await sessionWaiting('Tidy the settings page');
  const scenario = h.github.scenario(cloud.fullName);
  h.github.logs.set(7001, ACTIONS_LOG);
  scenario.checks = [{ name: 'PostgreSQL specs', required: true, status: 'COMPLETED', conclusion: 'FAILURE', jobId: 7001 }];
  scenario.mergeStateStatus = 'BLOCKED';
  await door.reread(s.prId);
  let session = await h.prisma.session.findUniqueOrThrow({ where: { id: s.sessionId } });
  assert.equal(session.mergeStatus, 'error');
  assert.match(String(session.mergeError), new RegExp(`The required check "PostgreSQL specs" failed on pull request #${s.number}`));
  assert.ok(session.mergeAfterTurnAt, 'the fix turn owes the merge after it, written in the turn\'s own transaction');
  assert.equal(session.mergeAfterTurnTarget, 'main');
  assert.equal(turns.length, 1);
  assert.equal(turns[0]!.clientTurnId, pullRequestFixTurnId(s.prId, s.head));
  assert.match(turns[0]!.content, /AssertionError: expected LANDED, got PULL_REQUEST/);
  assert.match(turns[0]!.content, new RegExp(`your commit updates pull request #${s.number}`));
  assert.match(turns[0]!.content, /fix round 1 of 2/);
  assert.doesNotMatch(turns[0]!.content, /ghp_abcdefghijklmnopqrstuvwxyz0123456789/);
  // Read again on the same head: no second turn.
  await h.prisma.session.update({ where: { id: s.sessionId }, data: { mergeStatus: 'pull_request' } });
  await door.reread(s.prId);
  assert.equal(turns.length, 1, 'one failed head is one turn');
  assert.equal((await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: s.prId } })).state, 'OPEN', 'the pull request stays open');

  // Round 2 on the fix's head, and nothing more after it.
  await mergedWith(s, SHA('fix-1'));
  await door.reread(s.prId);
  assert.equal(turns.length, 2);
  assert.match(turns[1]!.content, /fix round 2 of 2/);
  await mergedWith(s, SHA('fix-2'));
  await door.reread(s.prId);
  assert.equal(turns.length, 2, 'at most two rounds (D5)');
  session = await h.prisma.session.findUniqueOrThrow({ where: { id: s.sessionId } });
  assert.equal(session.mergeStatus, 'error');
  assert.equal(await h.prisma.githubPullRequest.count({ where: { sessionId: s.sessionId } }), 1, 'every round updated the same pull request');

  // The target moved: the merge is queued again, into the same pull request.
  scenario.checks = [{ name: 'PostgreSQL specs', required: true, status: 'IN_PROGRESS', conclusion: null }];
  scenario.mergeStateStatus = 'BLOCKED';
  const moved = await sessionWaiting('Fix the toolbar');
  scenario.checks = [{ name: 'PostgreSQL specs', required: true, status: 'COMPLETED', conclusion: 'SUCCESS' }];
  scenario.mergeStateStatus = 'BEHIND';
  await door.reread(moved.prId);
  assert.deepEqual(mergedAgain, [{ sessionId: moved.sessionId, pullRequestId: moved.prId, target: 'main' }]);

  // Closed on GitHub: an error naming who closed it.
  scenario.mergeStateStatus = 'BLOCKED';
  const closed = await sessionWaiting('Rename the menu');
  const pull = h.github.pulls.find((row) => row.number === closed.number)!;
  pull.state = 'CLOSED';
  pull.closedBy = 'octo-reviewer';
  await door.reread(closed.prId);
  const closedSession = await h.prisma.session.findUniqueOrThrow({ where: { id: closed.sessionId } });
  assert.equal(closedSession.mergeStatus, 'error');
  assert.match(String(closedSession.mergeError), new RegExp(`@octo-reviewer closed pull request #${closed.number} without merging it`));
  assert.equal((await h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id: closed.prId } })).state, 'CLOSED');
});

// ── The web board's states (docs/mocks/protected-branch-landing), read as the clients read them ─────────────────────

/** Six required checks, `passed` of them green; the rest still running, or one of them red. */
function requiredChecks(passed: number, failing = false) {
  return Array.from({ length: 6 }, (_, i) => ({
    name: i === 5 ? 'PostgreSQL specs' : `check ${i + 1}`, required: true,
    status: i < passed || (failing && i === 5) ? 'COMPLETED' : 'IN_PROGRESS',
    conclusion: i < passed ? 'SUCCESS' : failing && i === 5 ? 'FAILURE' : null,
    ...(failing && i === 5 ? { jobId: 9101 } : {}),
  }));
}

test('(16) every state the web board draws is read, with the pull request block and its workspace, from the real services', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  // LANDING_STATES_OUT: the seed for the screenshots. The owners can sign in with this password, and what is written
  // is the ids the pages are opened by. Without it the case only asserts the read models.
  const out = process.env.LANDING_STATES_OUT;
  const PASSWORD = 'landing-board-2026';
  const owner = await h.newOwner('board');
  const bare = await h.newOwner('no-github');
  for (const [id, label] of [[owner, 'board'], [bare, 'no-github']] as const) {
    await h.prisma.user.update({ where: { id }, data: { email: `${label}@landing-board.test`, passwordHash: hashPassword(PASSWORD) } });
  }
  await connectGithub(h, owner);
  const manifest: Record<string, unknown> = { password: PASSWORD, owners: { board: 'board@landing-board.test', noGithub: 'no-github@landing-board.test' } };

  // a: opened, 2 of 6 checks; d: main moved (the pull request's condition says BEHIND while the attempt is held).
  const a = await waitingOnPullRequest(h, owner, 'Opened with checks running');
  // The pull request board: this workspace lands through pull requests on purpose, since a new
  // workspace defaults to Push as me (migration 1870).
  await h.prisma.workspace.update({ where: { id: a.cloud.workspaceId }, data: { landingMode: 'PULL_REQUEST' } });
  a.scenario.checks = requiredChecks(2);
  await h.door.reread(a.prId);
  const d = await waitingOnPullRequest(h, owner, 'Main moved meanwhile');
  d.scenario.checks = requiredChecks(0);
  await h.door.reread(d.prId);
  await h.sql.query(`UPDATE "github_pull_request" SET "condition" = 'BEHIND' WHERE "id" = $1::uuid`, [d.prId]);

  // b: every required check green, a review is required.
  const b = await waitingOnPullRequest(h, owner, 'Waiting for the owner review');
  b.scenario.checks = requiredChecks(6);
  b.scenario.reviewDecision = 'REVIEW_REQUIRED';
  await h.door.reread(b.prId);

  // c: a required check failed on GitHub.
  const c = await waitingOnPullRequest(h, owner, 'A required check failed');
  h.github.logs.set(9101, ACTIONS_LOG);
  c.scenario.checks = requiredChecks(5, true);
  await h.door.reread(c.prId);
  assert.equal((await h.job(c.command.jobId)).state, 'CHECK_FAILED');

  // e: approved and merged.
  const e = await waitingOnPullRequest(h, owner, 'Merged by pull request');
  e.scenario.checks = requiredChecks(6);
  e.scenario.reviewDecision = 'APPROVED';
  e.scenario.mergeStateStatus = 'CLEAN';
  e.scenario.baseSha = UPSTREAM_TIP;
  e.scenario.mergeTree = () => SHA('Merged by pull request-tree');
  await h.door.reread(e.prId);
  assert.equal((await h.job(e.command.jobId)).state, 'LANDED');

  // closed on GitHub by someone else.
  const closed = await waitingOnPullRequest(h, owner, 'Closed on GitHub without merging');
  const pull = h.github.pulls.find((row) => row.number === closed.number)!;
  pull.state = 'CLOSED';
  pull.closedBy = 'sam';
  await h.door.reread(closed.prId);
  assert.equal((await h.job(closed.command.jobId)).errorCode, 'PULL_REQUEST_CLOSED');

  // f: Push as me refused, fell back to a pull request, and the workspace remembers the refusal.
  const f = await h.newWorkspace(owner, 'push-refused', { github: true });
  h.github.granted.set(f.installationId, GRANTED);
  await h.prisma.workspace.update({ where: { id: f.workspaceId }, data: { landingMode: 'PUSH_AS_ME' } });
  const fLanding = await h.queuedLanding(owner, f, 'Push as me fell back');
  const [fCommand] = await beatV2(h, f.runnerId, true);
  assert.equal(fCommand?.landVia, 'PUSH_AS_ME');
  const refusedWords = 'GH006: Protected branch update failed for refs/heads/main. Changes must be made through a pull request.';
  const fAnswered = await applyIntegrationJobResult(h.prisma as never, {
    jobId: fCommand.jobId, runnerId: f.runnerId, ownerId: owner,
    body: { ...h.pullRequestResult(fCommand, SHA('f-head'), SHA('f-tree')), pushRefusal: refusedWords },
  });
  const fScenario = h.github.scenario(f.fullName);
  fScenario.mergeStateStatus = 'BLOCKED';
  fScenario.checks = requiredChecks(6);
  fScenario.reviewDecision = 'REVIEW_REQUIRED';
  await h.door.advance(fAnswered.after!.pullRequestIds!);
  await pushAsMeDoor(h, f.fullName).service.afterJobResult(fCommand.jobId);

  // The settings: Push as me chosen with nothing refused, a workspace not from GitHub, and an installation that has
  // not accepted the pull request permissions.
  const pam = await h.newWorkspace(owner, 'push-as-me-on', { github: true });
  h.github.granted.set(pam.installationId, GRANTED);
  await h.prisma.workspace.update({ where: { id: pam.workspaceId }, data: { landingMode: 'PUSH_AS_ME' } });
  const notGithub = await h.newWorkspace(owner, 'not-from-github', { github: false });
  const pending = await h.newWorkspace(owner, 'permissions-pending', { github: true });
  h.github.granted.set(pending.installationId, { contents: 'write', metadata: 'read' });
  const unconnected = await h.newWorkspace(bare, 'github-not-connected', { github: true });
  h.github.granted.set(unconnected.installationId, GRANTED);

  // What the clients read.
  const workspaces = new WorkspacesService(
    h.prisma as never, new SessionsService(h.prisma as never, {} as never, {} as never), undefined, h.grants,
  );
  const settings = async (ownerId: string, ws: { workspaceId: string }) => (await workspaces.getWithUsage(ownerId, ws.workspaceId)).landing;
  assert.equal((await settings(owner, a.cloud)).mode, 'PULL_REQUEST');
  assert.deepEqual((await settings(owner, a.cloud)).pushAsMe, { available: true });
  assert.equal((await settings(owner, pam)).mode, 'PUSH_AS_ME');
  assert.equal((await settings(owner, f)).lastRefusal?.message, refusedWords);
  assert.equal((await settings(owner, notGithub)).mode, null);
  const pendingView = await settings(owner, pending);
  assert.equal(pendingView.permissionsPending?.account, 'owner');
  assert.match(pendingView.permissionsPending?.reviewUrl ?? '', /^https:\/\/github\.com\/settings\/installations\/\d+$/);
  assert.equal((await settings(owner, a.cloud)).permissionsPending, undefined);
  assert.deepEqual((await settings(bare, unconnected)).pushAsMe, { available: false, reason: 'GITHUB_NOT_CONNECTED' });

  const cards = async (projectId: string, jobId: string) => (await readInFlightJobs(h.prisma as never, projectId, jobId))[0]?.pullRequest;
  const aCard = await cards(a.landing.projectId, a.command.jobId);
  assert.equal(aCard?.workspaceId, a.cloud.workspaceId);
  assert.deepEqual([aCard?.condition, aCard?.checks.passed, aCard?.checks.required], ['CHECKS_PENDING', 2, 6]);
  assert.equal((await cards(b.landing.projectId, b.command.jobId))?.condition, 'REVIEW_REQUIRED');
  assert.equal((await cards(d.landing.projectId, d.command.jobId))?.condition, 'BEHIND');
  const fCard = await cards(fLanding.projectId, fCommand.jobId);
  assert.equal(fCard?.refusal?.via, 'PUSH_AS_ME');
  assert.equal(fCard?.workspaceId, f.workspaceId);
  // A landing into main is a promotion's, so its terminal states are read on the landing's own view (§2.9).
  const landingOf = async (w: { landing: { landingId: string } }) => {
    const row = await h.prisma.projectLanding.findUniqueOrThrow({ where: { id: w.landing.landingId } });
    return readLandingView(h.prisma as never, owner, row.sessionId);
  };
  const cView = await landingOf(c);
  assert.equal(cView?.currentAttempt?.state, 'CHECK_FAILED');
  assert.equal(cView?.pullRequest?.checks.failed[0]?.name, 'PostgreSQL specs');
  assert.equal((await landingOf(e))?.pullRequest?.state, 'MERGED');
  assert.equal((await landingOf(closed))?.pullRequest?.state, 'CLOSED');

  if (out) {
    const writeJson = (await import('node:fs')).writeFileSync;
    const ids = (w: { landing: { projectId: string; taskId: string }; cloud: { workspaceId: string } }) =>
      ({ projectId: w.landing.projectId, taskId: w.landing.taskId, workspaceId: w.cloud.workspaceId });
    manifest.cards = {
      a: ids(a), b: ids(b), c: ids(c), d: ids(d), e: ids(e), closed: ids(closed),
      f: { projectId: fLanding.projectId, taskId: fLanding.taskId, workspaceId: f.workspaceId },
    };
    manifest.settings = {
      pullRequest: a.cloud.workspaceId, pushAsMe: pam.workspaceId, refused: f.workspaceId, notFromGithub: notGithub.workspaceId,
      permissionsPending: pending.workspaceId, notConnected: unconnected.workspaceId,
    };
    manifest.grants = Object.fromEntries([...h.github.granted.entries()].map(([id, permissions]) => [String(id), permissions]));
    writeJson(out, JSON.stringify(manifest, null, 2));
  }
});

/** A member's answer that lets the team push with their GitHub connection. */
const ALLOWED = { pushAsMeAnswer: 'ALLOWED', pushAsMeAnsweredAt: new Date() } as const;

// docs/team-design.md §8.2: in a team the App's installation is the team's, and a member's own GitHub connection is used
// only to attribute their landings.
test("a team's landing is pushed with the connection of the member it answers to, and of nobody else", { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const teamId = randomUUID();
  await h.prisma.account.create({ data: { id: teamId, kind: 'TEAM', plan: 'TEAM', name: 'Harbor', slug: `harbor-${teamId.slice(0, 8)}` } });
  const [olive, mina] = [await h.newOwner('team-olive'), await h.newOwner('team-mina')];
  await h.prisma.accountMember.create({ data: { accountId: teamId, userId: olive, role: 'OWNER', ...ALLOWED } });
  await h.prisma.accountMember.create({ data: { accountId: teamId, userId: mina, role: 'MEMBER', ...ALLOWED } });
  await connectGithub(h, mina);
  const ws = await h.newWorkspace(teamId, 'team-push-as-me', { github: true });
  h.github.granted.set(ws.installationId, GRANTED);
  await h.prisma.workspace.update({ where: { id: ws.workspaceId }, data: { landingMode: 'PUSH_AS_ME' } });
  const leaseOwner = randomUUID();
  const mergeOf = async (person: string) => {
    const [sessionId, operationId] = [randomUUID(), randomUUID()];
    await h.prisma.session.create({ data: {
      id: sessionId, ownerId: teamId, creatorId: person, requestedById: person, responsibleId: person, workspaceId: ws.workspaceId, assignedRunnerId: ws.runnerId,
      title: 'Merge', prompt: 'merge', branch: `orbit/team-${sessionId.slice(0, 6)}`, isolationStatus: 'worktree', turnState: null,
      finishedAt: new Date(Date.now() - 60_000), mergeStatus: 'pending', mergeOperationId: operationId, mergeOperationOwner: leaseOwner, mergeTarget: 'main',
    } });
    return { sessionId, operationId, leaseOwner, branch: 'orbit/team', workDir: '/srv/team-push-as-me', targetBranch: 'main' };
  };
  const via = async (merge: Awaited<ReturnType<typeof mergeOf>>) => (await h.door.withMergeLanding([merge], true, true))[0]?.landVia;
  const { service, alerts } = pushAsMeDoor(h, ws.fullName);
  const ask = (merge: Awaited<ReturnType<typeof mergeOf>>) => service.ownerCredential({ id: ws.runnerId, ownerId: teamId }, {
    workspaceId: ws.workspaceId, host: 'github.com', path: ws.fullName, sessionId: merge.sessionId, mergeOperationId: merge.operationId, leaseOwner,
  });

  const [olives, minas, later] = [await mergeOf(olive), await mergeOf(mina), await mergeOf(mina)];
  assert.deepEqual([await via(olives), await via(minas)], ['PULL_REQUEST', 'PUSH_AS_ME'], "Olive is not connected, and Mina's connection is not Olive's to land with");
  assert.match(await refusedWith(ask(olives)), /^PUSH_AS_ME_REFUSED: Your GitHub account is not connected/);
  assert.equal((await ask(minas)).password, OWNER_TOKEN);
  assert.match(await refusedWith(ask(minas)), /^PUSH_AS_ME_ALREADY_ANSWERED/);
  assert.deepEqual(alerts.map(({ ownerId, personId }) => [ownerId, personId]), [[teamId, mina]], 'told to the member, as the team');

  // A project's landing is the one's who answers for the project, whoever asked for it.
  const { id: projectId } = await h.prisma.project.create({ data: { ownerId: teamId, title: 'Docs', requestedById: olive, responsibleId: mina } });
  assert.equal(await landingPerson(h.prisma, teamId, { projectId }), mina);

  // Nobody's connection is used for a team they have left.
  await h.prisma.accountMember.update({ where: { accountId_userId: { accountId: teamId, userId: mina } }, data: { removedAt: new Date() } });
  assert.equal(await via(later), 'PULL_REQUEST');
  assert.match(await refusedWith(ask(later)), /^PUSH_AS_ME_REFUSED/);
  assert.equal(await landingPerson(h.prisma, teamId, { projectId }), teamId);
});

// The owner's decision of 2026-12-22: "Ask each member once per team". The routes that take the answer are
// accounts/team-accounts.pg.spec.ts's.
test("a team lands as a member only while that member allows that team to, by a session's Merge and by a project's landing", { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const h = await harness(t);
  const mina = await h.newOwner('asked-mina');
  await connectGithub(h, mina);
  const newTeam = async (label: string) => {
    const teamId = randomUUID();
    await h.prisma.account.create({ data: { id: teamId, kind: 'TEAM', plan: 'TEAM', name: label, slug: `${label}-${teamId.slice(0, 8)}` } });
    await h.prisma.accountMember.create({ data: { accountId: teamId, userId: mina, role: 'MEMBER' } });
    const ws = await h.newWorkspace(teamId, label, { github: true });
    h.github.granted.set(ws.installationId, GRANTED);
    await h.prisma.workspace.update({ where: { id: ws.workspaceId }, data: { landingMode: 'PUSH_AS_ME' } });
    const door = pushAsMeDoor(h, ws.fullName);
    // Every token the door reads is read here.
    const { connections } = door.service as unknown as { connections: GithubConnectionService };
    const read = connections.ownerPushToken.bind(connections);
    let tokensRead = 0;
    connections.ownerPushToken = (personId) => { tokensRead += 1; return read(personId); };
    return { teamId, ws, ...door, tokensRead: () => tokensRead };
  };
  type Team = Awaited<ReturnType<typeof newTeam>>;
  const answer = (team: Team, given: 'ALLOWED' | 'REFUSED') => h.prisma.accountMember.update({
    where: { accountId_userId: { accountId: team.teamId, userId: mina } }, data: { pushAsMeAnswer: given, pushAsMeAnsweredAt: new Date() },
  });

  /** A Merge of Mina's session, handed out, and its request for the token. */
  const merge = async (team: Team) => {
    const [sessionId, operationId, leaseOwner] = [randomUUID(), randomUUID(), randomUUID()];
    await h.prisma.session.create({ data: {
      id: sessionId, ownerId: team.teamId, creatorId: mina, requestedById: mina, responsibleId: mina, workspaceId: team.ws.workspaceId,
      assignedRunnerId: team.ws.runnerId, title: 'Merge', prompt: 'merge', branch: `orbit/asked-${sessionId.slice(0, 6)}`, isolationStatus: 'worktree',
      turnState: null, finishedAt: new Date(Date.now() - 60_000), mergeStatus: 'pending', mergeOperationId: operationId, mergeOperationOwner: leaseOwner, mergeTarget: 'main',
    } });
    const [command] = await h.door.withMergeLanding(
      [{ sessionId, operationId, leaseOwner, branch: 'orbit/asked', workDir: '/srv/asked', targetBranch: 'main' }], true, true);
    return {
      landVia: command?.landVia,
      ask: () => team.service.ownerCredential({ id: team.ws.runnerId, ownerId: team.teamId }, {
        workspaceId: team.ws.workspaceId, host: 'github.com', path: team.ws.fullName, sessionId, mergeOperationId: operationId, leaseOwner,
      }),
      taken: async () => (await h.prisma.session.findUniqueOrThrow({ where: { id: sessionId } })).mergeOwnerTokenFor !== null,
      reportBack: () => team.service.afterMergeResult(sessionId, {
        operationId, leaseOwner, status: 'merged', targetBranch: 'main', landVia: 'PUSH_AS_ME', pushedAs: 'OWNER',
      } as never),
    };
  };
  /** The landing of a project Mina answers for, handed out and at its push, and its request for the token. */
  const land = async (team: Team, label: string) => {
    const { jobId } = await h.queuedLanding(team.teamId, team.ws, label, 'MAIN', mina);
    const [command] = await beatV2(h, team.ws.runnerId, true);
    assert.equal(command?.jobId, jobId);
    await receiveIntegrationJobProgress(h.prisma as never, team.ws.runnerId, jobId, {
      claimGeneration: command.claimGeneration, leaseOwner: command.leaseOwner, phase: 'PUSH',
      testedSha: SHA(`tested-${label}`), testedTreeSha: SHA(`tested-tree-${label}`), sourceSha: WORK_TIP, targetShaBefore: UPSTREAM_TIP,
    }, team.teamId);
    return {
      landVia: command.landVia,
      ask: () => team.service.ownerCredential({ id: team.ws.runnerId, ownerId: team.teamId }, {
        workspaceId: team.ws.workspaceId, host: 'github.com', path: team.ws.fullName,
        jobId, claimGeneration: command.claimGeneration, leaseOwner: command.leaseOwner,
      }),
      taken: async () => (await h.job(jobId)).ownerTokenGeneration !== null,
      reportBack: () => team.service.afterJobResult(jobId),
      end: () => h.prisma.projectIntegrationJob.update({ where: { id: jobId }, data: { state: 'CANCELLED', finishedAt: new Date() } }),
    };
  };
  const both = async (team: Team, label: string) => {
    const landing = await land(team, label);
    await landing.end();
    return [(await merge(team)).landVia, landing.landVia];
  };
  const [harbor, quay] = [await newTeam('harbor'), await newTeam('quay')];

  assert.deepEqual(await both(harbor, 'unanswered'), ['PULL_REQUEST', 'PULL_REQUEST'], 'nobody has asked her');
  await answer(harbor, 'REFUSED');
  assert.deepEqual(await both(harbor, 'refused'), ['PULL_REQUEST', 'PULL_REQUEST'], 'she refused');
  assert.equal(harbor.tokensRead(), 0, 'and no token was read for either');

  await answer(harbor, 'ALLOWED');
  const [allowedMerge, allowedLanding] = [await merge(harbor), await land(harbor, 'allowed')];
  for (const allowed of [allowedMerge, allowedLanding]) {
    assert.equal(allowed.landVia, 'PUSH_AS_ME');
    assert.equal((await allowed.ask()).password, OWNER_TOKEN, "it is Mina's token");
  }
  assert.equal(harbor.tokensRead(), 2);
  assert.deepEqual(await both(quay, 'another team'), ['PULL_REQUEST', 'PULL_REQUEST'], 'allowing one team allows no other');
  assert.equal(quay.tokensRead(), 0);

  // Withdrawn with a landing of each kind handed out and not yet pushed: neither gets a token, or spends its one answer.
  await allowedLanding.end();
  const [heldMerge, heldLanding] = [await merge(harbor), await land(harbor, 'withdrawn')];
  assert.deepEqual([heldMerge.landVia, heldLanding.landVia], ['PUSH_AS_ME', 'PUSH_AS_ME']);
  await answer(harbor, 'REFUSED');
  for (const held of [heldMerge, heldLanding]) {
    assert.match(await refusedWith(held.ask()), /^PUSH_AS_ME_REFUSED: The member this landing answers to has not allowed/);
    assert.equal(await held.taken(), false);
  }
  assert.equal(harbor.tokensRead(), 2, 'no token was read');

  // The tokens handed out before it was withdrawn are still retired.
  h.github.tokenCalls.splice(0);
  assert.deepEqual(await allowedLanding.reportBack(), { refreshed: true, revoked: 1, failure: null });
  assert.equal((await allowedMerge.reportBack())?.failure, null);
  assert.ok(h.github.tokenCalls.some((call) => call.kind === 'REVOKE' && call.accessToken === OWNER_TOKEN));

  // Raised to an answer again, then made a VIEWER: a VIEWER's connection is never used.
  await answer(harbor, 'ALLOWED');
  await heldLanding.end();
  await h.prisma.accountMember.update({ where: { accountId_userId: { accountId: harbor.teamId, userId: mina } }, data: { role: 'VIEWER' } });
  assert.deepEqual(await both(harbor, 'viewer'), ['PULL_REQUEST', 'PULL_REQUEST']);
});

/** Main of one repository, another project's landing that can hold it, and a door that knows the line. */
async function mainToHold(t: Parameters<typeof landingHoldWorld>[0], label: string) {
  const h = await harness(t);
  const world = await landingHoldWorld(t, URL_!, { line: true });
  const ownerId = await h.newOwner(label);
  const cloud = await h.newWorkspace(ownerId, label, { github: true });
  h.github.granted.set(cloud.installationId, GRANTED);
  const repoUrl = `https://github.com/${cloud.fullName}`;
  process.env.ORBIT_LANDING_HOLD_REPOS = repoUrl;
  const account = { ownerId, runnerId: cloud.runnerId, workspaceId: cloud.workspaceId };
  const holder = await world.judged(await world.submitted(await world.newProject(repoUrl, account)));
  Object.assign(h.github.scenario(cloud.fullName), {
    mergeStateStatus: 'CLEAN', baseSha: UPSTREAM_TIP, mergeTree: (pull: FakePull) => SHA(`tree of ${pull.headSha}`),
  });
  const door = h.doorWith({ holdLine: world.line });
  /** A landing GitHub refused at main: pushed for a pull request that GitHub would merge. */
  const pushed = async (title: string) => {
    const { jobId } = await h.queuedLanding(ownerId, cloud, title);
    const command = (await h.beat(cloud.runnerId, true)).find((one) => one.jobId === jobId);
    assert.ok(command, `${title}: handed out`);
    return forPullRequest(command);
  };
  const forPullRequest = async (command: IntegrationJobCommand) => {
    const head = SHA(`head of ${command.jobId}`);
    await applyIntegrationJobResult(h.prisma as never, {
      jobId: command.jobId, runnerId: cloud.runnerId, ownerId, body: h.pullRequestResult(command, head, SHA(`tree of ${head}`)),
    });
    return { jobId: command.jobId, head, pullRequestId: (await h.job(command.jobId)).pullRequestId! };
  };
  const pull = (id: string) => h.prisma.githubPullRequest.findUniqueOrThrow({ where: { id } });
  const merges = () => h.github.calls.filter((call) => call.method === 'PUT').map((call) => (call.body as { sha: string }).sha);
  const release = (holdId: string) => releaseHold(world.db, { ownerId, holdId });
  return { h, world, ownerId, cloud, holder, door, pushed, forPullRequest, pull, merges, release };
}

test('(30) a pull request stays open while main is held, and goes in on its turn', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const { h, world, holder, door, pushed, pull, merges } = await mainToHold(t, 'held-pull-request');
  const first = await pushed('Waits for main first');
  const second = await pushed('Waits for main second');
  const hold = await world.start(holder, new Date());
  assert.equal(hold.state, 'HELD', 'a pull request that is open moves nothing yet');

  await door.advance([first.pullRequestId]);
  await door.advance([second.pullRequestId]);
  const waiting = await pull(first.pullRequestId);
  assert.deepEqual([waiting.state, waiting.condition, waiting.mergingAt], ['OPEN', 'MERGEABLE', null]);
  assert.ok(waiting.mergeHeldAt, 'it is in the line');
  await door.reread(first.pullRequestId);
  await world.line.advance();
  assert.deepEqual((await pull(first.pullRequestId)).mergeHeldAt, waiting.mergeHeldAt, 'reading it again keeps its place');
  assert.deepEqual(merges(), [], 'and GitHub was asked to merge nothing');
  assert.equal((await h.job(first.jobId)).state, 'PULL_REQUEST');

  // The landing that has the branch does not wait for its own hold.
  await world.pass(holder);
  assert.equal((await world.rowOf(holder.id)).state, 'LANDING');
  await door.reread(first.pullRequestId);
  assert.deepEqual(merges(), [], 'the others still wait while it lands');
  // Afterwards they go in one before the other, each once: while GitHub merges the first, the second still waits.
  let meanwhile: string[] = [];
  h.github.onMerge = async () => {
    h.github.onMerge = null;
    await door.reread(second.pullRequestId);
    meanwhile = merges();
  };
  await world.land(holder);
  assert.equal((await world.rowOf(holder.id)).state, 'LANDED');
  await world.line.advance();
  assert.deepEqual(meanwhile, [first.head], 'the second waits for the first');
  assert.deepEqual(merges(), [first.head, second.head], 'in the order they asked, with the commit each was pushed with');
  for (const { pullRequestId, jobId } of [first, second]) {
    const merged = await pull(pullRequestId);
    assert.deepEqual([merged.state, merged.mergeHeldAt, merged.mergingAt], ['MERGED', null, null]);
    assert.equal((await h.job(jobId)).state, 'LANDED');
  }
  assert.equal((await world.holdOf(hold.id)).state, 'FREE');

  const later = await pushed('Nobody holds main any more');
  await door.advance([later.pullRequestId]);
  assert.equal((await pull(later.pullRequestId)).state, 'MERGED', 'merged as soon as GitHub allows');
  assert.deepEqual(merges(), [first.head, second.head, later.head]);
});

test('(31) a LAND_PROMOTION job is not handed out while main is held, and is in its turn afterwards', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const { h, world, ownerId, cloud, holder, door, pushed, forPullRequest, pull, merges, release } = await mainToHold(t, 'held-promotion');
  const waitsLonger = await pushed('Its pull request waits longer');
  const another = await world.judged(await world.submitted(await world.newProject(holder.project.repoUrl, holder.project.account)));
  const hold = await world.start(holder, new Date());
  /** How many the hold's card says are waiting, and whether another landing is offered a hold. */
  const shown = async () => {
    const reader = await personReading(world.prisma, ownerId, ownerId);
    const [card] = await landingHoldDtos(world.prisma, ownerId, [await world.holdOf(hold.id)], reader);
    const offers = await candidateHolds(world.prisma, ownerId, [await world.rowOf(another.id)], () => reader);
    return { state: card!.state, waiting: card!.waitingCount, offered: offers.get(another.id)!.canHold ?? false };
  };
  await door.advance([waitsLonger.pullRequestId]);
  const { jobId } = await h.queuedLanding(ownerId, cloud, 'Confirmed while main is held');
  const onProjectBranch = await h.queuedLanding(ownerId, cloud, 'Onto its project branch', 'PROJECT_BRANCH');
  assert.deepEqual((await h.beat(cloud.runnerId, true)).map((one) => one.jobId), [onProjectBranch.jobId], 'only what moves another branch');
  assert.deepEqual([(await h.job(jobId)).state, Number((await h.job(jobId)).claimGeneration)], ['QUEUED', 0]);
  assert.deepEqual(await shown(), { state: 'HELD', waiting: 2, offered: false }, 'the pull request and the job are both counted');

  await release(hold.id);
  assert.deepEqual(await shown(), { state: 'DRAINING', waiting: 2, offered: false }, 'no new hold while they wait to go in');
  assert.deepEqual(await h.beat(cloud.runnerId, true), [], 'not before its turn either');
  await world.line.advance();
  assert.deepEqual(merges(), [waitsLonger.head], 'the pull request that waited longer went first');
  assert.deepEqual(await shown(), { state: 'DRAINING', waiting: 1, offered: false }, 'nor while the job alone is left');
  const command = (await h.beat(cloud.runnerId, true)).find((one) => one.jobId === jobId);
  assert.ok(command, 'then the job is handed out');
  await world.line.advance();
  assert.deepEqual(await shown(), { state: 'DRAINING', waiting: 0, offered: false }, 'the branch is not free while it lands');
  const landing = await forPullRequest(command);
  await world.line.advance();
  assert.deepEqual(await shown(), { state: 'FREE', waiting: 0, offered: true });
  await door.advance([landing.pullRequestId]);
  assert.equal((await pull(landing.pullRequestId)).state, 'MERGED');

  // Nobody holds main: handed out at the next heartbeat.
  const next = await h.queuedLanding(ownerId, cloud, 'Main is free');
  assert.deepEqual((await h.beat(cloud.runnerId, true)).map((one) => one.jobId), [next.jobId]);
});

test('(31) a LAND_PROMOTION job claimed in the instant main is taken is given back', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const { h, world, ownerId, cloud, holder, release } = await mainToHold(t, 'claimed-promotion');
  const { jobId } = await h.queuedLanding(ownerId, cloud, 'Claimed as main is taken');
  let hold: Awaited<ReturnType<typeof world.start>> | undefined;
  const racing = new Proxy(h.prisma, {
    get(target, name) {
      const value = Reflect.get(target, name);
      if (name !== '$queryRaw') return typeof value === 'function' ? value.bind(target) : value;
      return async (...args: unknown[]) => {
        const rows = await (value as (...given: unknown[]) => Promise<Array<{ id: string }>>).apply(target, args);
        if (!hold && (await h.job(jobId)).state === 'RUNNING') hold = await world.start(holder, new Date());
        return rows;
      };
    },
  });
  const handed = await new IntegrationJobRelay(racing as never, undefined, h.grants).dispatch({
    runnerId: cloud.runnerId, leaseOwner: randomUUID(), draining: false, capabilities: [INTEGRATION_JOB_CLAIM, INTEGRATION_PULL_REQUEST_CAPABILITY],
  });
  assert.equal(hold?.state, 'TAKING', 'the claim is a write under way for whoever takes the branch');
  assert.deepEqual(handed, []);
  assert.deepEqual([(await h.job(jobId)).state, (await h.job(jobId)).claimLeaseOwner], ['QUEUED', null]);
  await reapLandingHolds(world.db);
  assert.equal((await world.holdOf(hold.id)).state, 'HELD');
  await release(hold.id);
  await world.line.advance();
  assert.deepEqual((await h.beat(cloud.runnerId, true)).map((one) => one.jobId), [jobId]);
});

test('(32) a hold being taken waits for the merge Orbit has asked GitHub for, and for no longer than 2 minutes', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const { h, world, holder, door, pushed, pull, merges, release } = await mainToHold(t, 'merging-pull-request');
  /** The door asks GitHub to merge it, and GitHub has not answered yet. */
  const asking = async (id: string) => {
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    let read: Promise<void> = Promise.resolve();
    await new Promise<void>((reached) => {
      h.github.onMerge = async () => { h.github.onMerge = null; reached(); await answered; };
      read = door.advance([id]);
    });
    return { mergingAt: (await pull(id)).mergingAt, answer: async () => { answer(); await read; } };
  };

  const quick = await pushed('GitHub answers');
  const first = await asking(quick.pullRequestId);
  assert.ok(first.mergingAt, 'marked, and committed, before GitHub is asked');
  const hold = await world.start(holder, new Date());
  assert.equal(hold.state, 'TAKING');
  await reapLandingHolds(world.db, after(first.mergingAt, 1));
  assert.equal((await world.holdOf(hold.id)).state, 'TAKING', 'it waits for the answer');
  await first.answer();
  assert.deepEqual([(await pull(quick.pullRequestId)).state, merges()], ['MERGED', [quick.head]], 'what was asked before the hold goes in');
  await reapLandingHolds(world.db);
  assert.equal((await world.holdOf(hold.id)).state, 'HELD');
  await release(hold.id);
  await world.line.advance();
  assert.equal((await world.holdOf(hold.id)).state, 'FREE');

  const lost = await pushed('GitHub never answers');
  const second = await asking(lost.pullRequestId);
  const project = await world.newProject(holder.project.repoUrl, holder.project.account);
  const again = await world.start(await world.submitted(project), new Date());
  assert.equal(again.state, 'TAKING');
  await reapLandingHolds(world.db, new Date(second.mergingAt!.getTime() + 119_000));
  assert.equal((await world.holdOf(again.id)).state, 'TAKING', 'not before 2 minutes');
  await reapLandingHolds(world.db, after(second.mergingAt!, 2));
  assert.equal((await world.holdOf(again.id)).state, 'HELD', 'then it is given up on');
  await second.answer();
});

test('(33) a pull request and a LAND_PROMOTION that waited are in the figures of the hold, and not in the median', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const { h, world, ownerId, cloud, holder, door, pushed, forPullRequest, pull, release } = await mainToHold(t, 'held-figures');
  const now = new Date();
  const [goes, closed] = [await pushed('Goes in later'), await pushed('Closed while it waits')];
  const hold = await world.start(holder, new Date());
  await door.advance([goes.pullRequestId]);
  await door.advance([closed.pullRequestId]);
  const [lands, dropped] = [await h.queuedLanding(ownerId, cloud, 'Lands later'), await h.queuedLanding(ownerId, cloud, 'Stopped while it waits')];
  // How long ago each took its place, so that whole minutes are exact.
  await h.prisma.githubPullRequest.update({ where: { id: goes.pullRequestId }, data: { mergeHeldAt: after(now, -30) } });
  await h.prisma.projectIntegrationJob.update({ where: { id: lands.jobId }, data: { createdAt: after(now, -20) } });
  const figures = () => landingHoldFigures(world.side, { repo: holder.project.repoUrl, since: after(now, -60), until: after(now, 60) });
  const waits = async () => {
    const { delayed } = await figures();
    return [goes.pullRequestId, closed.pullRequestId, lands.jobId, dropped.jobId].map((id) => {
      const [one, ...more] = delayed.filter((entry) => entry.id === id);
      assert.deepEqual(more, [], 'one wait is one entry');
      return [one!.kind, one!.left, one!.left === 'SENT' ? Math.floor(one!.waited_minutes) : null, one!.skipped];
    });
  };
  /** 90 seconds went by and what has the turn has not gone. */
  const lapses = async () => {
    await h.prisma.landingHold.update({ where: { id: hold.id }, data: { turnAt: new Date(Date.now() - 91_000) } });
    await world.line.advance();
  };

  await world.line.advance();
  assert.deepEqual(await waits(), [
    ['PULL_REQUEST', 'WAITING', null, null], ['PULL_REQUEST', 'WAITING', null, null],
    ['LAND_PROMOTION', 'WAITING', null, null], ['LAND_PROMOTION', 'WAITING', null, null],
  ]);
  Object.assign(h.github.pulls.find((one) => one.headSha === closed.head)!, { state: 'CLOSED', closedBy: 'somebody' });
  await door.reread(closed.pullRequestId);
  await h.prisma.$transaction((tx) => stopInFlightJob(tx, { projectId: dropped.projectId, jobId: dropped.jobId, now: new Date(), cause: 'TASK_REOPEN' }));
  await world.line.advance();
  const left = [['PULL_REQUEST', 'WITHDRAWN', null, null], ['LAND_PROMOTION', 'CANCELLED', null, null]];
  assert.deepEqual((await waits()).filter((_, index) => index % 2 === 1), left);

  // Each has its turn and cannot go: GitHub does not merge the one, and no runner takes up the other.
  const scenario = h.github.scenario(cloud.fullName);
  scenario.refuses = ['merge', 'rebase', 'squash'];
  await release(hold.id);
  await world.line.advance();
  assert.equal((await world.holdOf(hold.id)).turnId, goes.pullRequestId);
  await lapses();
  assert.equal((await world.holdOf(hold.id)).turnId, lands.jobId);
  await lapses();
  assert.equal((await world.holdOf(hold.id)).state, 'FREE');
  const skipped = (state: string, minutes: Array<number | null>) => [
    ['PULL_REQUEST', state, minutes[0], 'NOT_MERGED x1'], left[0], ['LAND_PROMOTION', state, minutes[1], 'NOT_CLAIMED x1'], left[1],
  ];
  assert.deepEqual(await waits(), skipped('WAITING', [null, null]), 'their waits go on');

  // They meet the next hold, and go in after it. Their waits stay with the hold they met first.
  scenario.refuses = [];
  const next = await world.start(await world.submitted(await world.newProject(holder.project.repoUrl, holder.project.account)), new Date());
  await world.line.advance();
  assert.deepEqual((await world.holdOf(next.id)).delayed, []);
  await release(next.id);
  await world.line.advance();
  assert.equal((await pull(goes.pullRequestId)).state, 'MERGED');
  const command = (await h.beat(cloud.runnerId, true)).find((one) => one.jobId === lands.jobId);
  assert.ok(command, 'handed out on its turn');
  await world.line.advance();
  assert.equal((await waits())[2]![1], 'WAITING', 'its runner may still give it back');
  await forPullRequest(command);
  await world.line.advance();
  assert.deepEqual(await waits(), skipped('SENT', [30, 20]));

  const { summary, holds } = await figures();
  assert.deepEqual([summary.holds, summary.pull_requests_delayed, summary.promotions_delayed], [2, 2, 2]);
  assert.deepEqual([summary.merges_delayed, summary.merges_sent, summary.median_merge_wait_minutes], [0, 0, null], 'the trial is judged on session merges alone');
  assert.deepEqual(holds.map((one) => [one.merges_delayed, one.pull_requests_delayed, one.promotions_delayed, one.projects_delayed, one.skipped]),
    [[0, 2, 2, 4, 2], [0, 0, 0, 0, 0]]);
});

test('(34) with the switch unset, or a hold that cannot be read, a pull request merges at once and a LAND_PROMOTION job is handed out', { skip: !URL_, concurrency: 1, timeout: 300_000 }, async (t) => {
  const { h, world, ownerId, cloud, holder, door, pushed, pull, merges } = await mainToHold(t, 'switched-off');
  const goesIn = async (title: string) => {
    const before = merges().length;
    // `pushed` asserts that the job is handed out at the next heartbeat.
    const { pullRequestId, jobId, head } = await pushed(title);
    await door.advance([pullRequestId]);
    const merged = await pull(pullRequestId);
    assert.deepEqual([merged.state, merged.mergeHeldAt, merged.mergeSkippedAt], ['MERGED', null, null], title);
    assert.deepEqual(merges().slice(before), [head], `${title}: GitHub is asked once`);
    assert.equal((await h.job(jobId)).state, 'LANDED');
    return merged;
  };
  const hold = await world.start(holder, new Date());
  assert.equal(hold.state, 'HELD');

  const repos = process.env.ORBIT_LANDING_HOLD_REPOS;
  delete process.env.ORBIT_LANDING_HOLD_REPOS;
  assert.equal((await goesIn('The switch is unset')).mergingAt, null);
  assert.deepEqual(await world.holdOf(hold.id), hold, 'the hold from before is neither used nor changed');

  process.env.ORBIT_LANDING_HOLD_REPOS = repos;
  await h.prisma.$executeRaw`ALTER TABLE "landing_hold" RENAME TO "landing_hold_gone"`;
  try {
    await goesIn('The hold cannot be read');
  } finally {
    await h.prisma.$executeRaw`ALTER TABLE "landing_hold_gone" RENAME TO "landing_hold"`;
  }

  // The same landing does wait where the hold can be read, so what went in above is not the test's doing.
  await h.queuedLanding(ownerId, cloud, 'Main is held');
  assert.deepEqual(await h.beat(cloud.runnerId, true), []);
});
