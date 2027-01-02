/**
 * The private-row half of the tenant isolation census (docs/team-design.md §7.1): in a team, what a member gets of a
 * piece of work that is another member's private one, and what a VIEWER gets, on every route behind JwtAuthGuard and
 * the runner gate that reads sessions, tasks, projects, schedules or anything under them.
 *
 * A route whose cross-account case names a piece of work, or a row under one, has its private-row case from that: the
 * same request, on the private objects of somebody else in the team. Any other route that reads, and any whose
 * cross-account case is only read by hand, has a line in exactly one of the three rosters below: what it is asked that
 * names private work, that it answers a list, a search or a count of work, or why nobody's work is in its answer.
 *
 * tenant-isolation-census.spec.ts holds that to the routes the app mounts and is red for each line taken away. Its two
 * pg specs send the cases to the production apiserver: refused, with nothing written, to each member the work is not,
 * and answered to the one whose it is. They also ask every route that reads twice, with the work private and with it
 * shared: what another member is answered may differ on the routes PRIVATE_ROW_LISTS names, has to on each of them, and
 * on no other.
 */
import { ACCOUNT_STREAMS, TENANT_ISOLATION_CASES, graphCursor, type Tenant, type TenantRequest } from './tenant-isolation-cases';
import { RUNNER_ISOLATION_CASES, type RunnerTenant } from './tenant-isolation-runner-cases';
import { VIEWER_POST_READS } from './team-role-cases';

/**
 * A word only what is said in a private set has in it: an answer that has it shows somebody's private work. What its
 * cards ask the team's admins is said to them, and has not (`cardsForAdmins`).
 */
export const PRIVATE_WORD = 'zebrafish';

/** Rows under a private set's work that no `Tenant` has: what the cases below name. */
export interface PrivateRows {
  conditionId: string;
  scheduleRunId: string;
  scheduleRequestId: string;
  scheduleDraftId: string;
  candidateId: string;
  planStepId: string;
  holdId: string;
  askRequestId: string;
  secretGrantId: string;
  secretRequestId: string;
  matchDeliveryId: string;
  sandboxId: string;
}

/** With it, two things of the team's own that say something of the set: a runner that is stopping while it holds work of it, and an accepted wiki entry its session doubts. */
export type PrivateSet = Tenant & { rows: PrivateRows; stoppingRunnerId: string; doubtedEntryId: string };

/**
 * Which of a set's objects are a piece of work or a row under one. The rest are the team's own, or a person's: its
 * workspaces, runners, lists, Files, wiki, keys. The pg specs ask the database of every object of a set, both ways.
 */
export const WORK_OBJECTS: ReadonlySet<string> = new Set([
  'sessionId', 'evidenceSessionId', 'landingSessionId', 'approvalId', 'turnId', 'subagentRunId', 'eventId', 'sessionRequestId', 'attachmentId',
  'taskId', 'commentId', 'evidenceTaskId', 'evidenceCommentId', 'dependencyTaskId',
  'projectId', 'projectTaskId', 'attemptId', 'projectCriterionId', 'openItemId', 'doneRequestItemId', 'blockerId', 'fuseEpisodeId', 'handoffId',
  'promotionId', 'changeRequestId', 'integrationJobId', 'criteriaIntentId',
  'watchId', 'watchDeliveryId', 'scheduleId',
  'wikiChatId', 'wikiChatDraftId', 'wikiPlanCardId', 'wikiChangesetId', 'wikiChangesetOpId', 'wikiEntryId',
  'driveChatId', 'driveChatGroupId', 'driveChatHeldGroupId', 'driveChatQuestionId',
  ...['sessionId', 'purgedSessionId', 'taskId', 'projectId', 'attachmentId', 'storedFileId', 'shareLinkId'].map((key) => `spare.${key}`),
  ...['conditionId', 'scheduleRunId', 'scheduleRequestId', 'scheduleDraftId', 'candidateId', 'planStepId', 'holdId', 'askRequestId', 'secretGrantId',
    'secretRequestId', 'matchDeliveryId', 'sandboxId'].map((key) => `rows.${key}`),
  ...['callingSessionId', 'coordinatorSessionId', 'newCoordinatorSessionId', 'machineSessionId', 'orphanSessionId', 'landingSessionId',
    'takeoverSessionId', 'activateSessionId', 'inboxSessionId', 'turnSessionId', 'shellTurnId', 'finalizeSessionId', 'sessionAttachmentId',
    'uploadedFileId', 'evidenceRevisionId', 'runningTaskId', 'runningTaskSessionId', 'allowedApprovalId', 'subagentRunId', 'workflowRunId',
    'artifactRequestId', 'integrationJobId', 'landingTaskId', 'secretGrantId', 'removingSecretGrantId', 'replyRequestId', 'interruptSessionId',
    'endSessionId', 'completedSessionId', 'deletedSessionId', 'archivedSessionId', 'coordinatorItemId', 'handOverItemId', 'failedTaskId', 'watchId',
    'verifierTaskId', 'verifiedTaskId', 'listTaskId', 'confirmTaskId', 'confirmRunSessionId', 'confirmRequestId', 'reviewerSessionId',
    'wikiSessionId', 'helpAskSessionId', 'sharedSessionId', 'sharedSessionAttachmentId', 'sharedTaskId', 'sharedTaskRunSessionId',
    'sharedTaskAttachmentId', 'sharedProjectId', 'sharedProjectTaskId', 'sharedProjectRunSessionId', 'sharedProjectAttachmentId',
  ].map((key) => `runner.${key}`),
]);

/**
 * Of those, the cards about what the whole team shares. Its admins answer them whatever work they were asked in, so the
 * door lets an admin through to them: they are shown what is asked and by whom, and nothing of the session behind it (§7.3).
 */
export const cardsForAdmins = (of: PrivateSet): string[] => [of.changeRequestId, of.rows.secretRequestId, of.rows.holdId];

/** A set whose every object is spelled by its own name, `<spare.taskId>`, to read which of them a request names. */
const spelled = (path: string): never => new Proxy({}, {
  get: (_, key) => (['spare', 'runner', 'rows'].includes(String(key)) ? spelled(`${path}${String(key)}.`) : `<${path}${String(key)}>`),
}) as never;

/** The pieces of work, and the rows under one, that a case names of the set it is asked about. */
export const workNamedBy = (request: (of: never, mine: never) => TenantRequest): string[] =>
  [...JSON.stringify(request(spelled(''), spelled('mine.'))).matchAll(/<([\w.]+)>/g)].map((match) => match[1]).filter((key) => WORK_OBJECTS.has(key));

const on = (id: string, body?: object): TenantRequest => ({ params: { id }, ...(body && { body }) });
const guestOf = (of: PrivateSet, params: object = {}, body?: object): TenantRequest => ({ params: { id: of.sessionId, ...params }, ...(body && { body }) });
const candidateOf = (of: PrivateSet, body: object = {}): TenantRequest => ({ params: { id: of.projectId, candidateId: of.rows.candidateId }, body });
const criterionOf = (of: PrivateSet, body: object = {}): TenantRequest => ({ params: { id: of.projectId, criterionId: of.projectCriterionId }, body });
/** The routes under both of a pair of prefixes: Files answers at two, and so do workspaces. */
const both = <Line>(first: string, second: string, routes: Readonly<Record<string, Line>>): Record<string, Line> =>
  Object.fromEntries([first, second].flatMap((prefix) => Object.entries(routes).map(([route, line]) => [route.replace('*', prefix), line])));

/** The routes whose cross-account case is read by hand, each with a request that names a private piece of work or a row under one. */
export const PRIVATE_ROW_CASES: Readonly<Record<string, (of: PrivateSet) => TenantRequest>> = {
  // The positive control must leave the private fixture private for the reads that follow it.
  'PATCH /account/work/:kind/:id/visibility': (of) => ({ params: { kind: 'task', id: of.taskId }, body: { visibility: 'PRIVATE' } }),
  'POST /account/work/task/:id/move-out': (of) => on(of.taskId),

  'GET /conditions/:id': (of) => on(of.rows.conditionId),

  // ── schedules ──
  'GET /schedules/:id': (of) => on(of.scheduleId),
  'GET /schedules/:id/runs': (of) => on(of.scheduleId),
  'GET /schedules/:id/change': (of) => on(of.scheduleId),
  'POST /schedules/:id/change': (of) => on(of.scheduleId, { text: 'every two days' }),
  'POST /schedules/:id/pause': (of) => on(of.scheduleId),
  'POST /schedules/:id/resume': (of) => on(of.scheduleId),
  'POST /schedules/:id/rename': (of) => on(of.scheduleId, { title: 'renamed by the census' }),
  'POST /schedules/:id/run': (of) => on(of.scheduleId),
  'POST /schedules/:id/undo': (of) => on(of.scheduleId, { revision: 2 }),
  'DELETE /schedules/:id': (of) => on(of.scheduleId),
  'POST /schedule-runs/:id/stop': (of) => on(of.rows.scheduleRunId),
  'GET /schedule-requests/:id': (of) => on(of.rows.scheduleDraftId),
  'POST /schedule-requests/:id/allow': (of) => on(of.rows.scheduleRequestId, {}),
  'POST /schedule-requests/:id/decline': (of) => on(of.rows.scheduleDraftId),
  'GET /sessions/:id/schedule-cards': (of) => on(of.sessionId),

  // ── a project's criteria and landings ──
  'POST /projects/:id/criteria/:criterionId/confirmations': (of) => criterionOf(of, { evidence: 'the census' }),
  'POST /projects/:id/criteria/:criterionId/confirmations/withdraw': (of) => criterionOf(of, { reason: 'the census' }),
  'POST /projects/:id/criteria/:criterionId/checks': (of) => criterionOf(of),
  'POST /projects/:id/landings/candidates': (of) => on(of.projectId, { taskIds: [of.projectTaskId], ownerBrief: 'the census' }),
  'POST /projects/:id/landings/:candidateId/approve': (of) => candidateOf(of),
  'POST /projects/:id/landings/:candidateId/decline': (of) => candidateOf(of, { reason: 'the census' }),
  'POST /projects/:id/landings/:candidateId/clear-injection': (of) => candidateOf(of),
  'POST /projects/:id/landings/:candidateId/cancel': (of) => candidateOf(of),
  'POST /projects/:id/landings/:candidateId/hold': (of) => candidateOf(of),
  'POST /projects/:id/landings/:candidateId/hold/request': (of) => candidateOf(of),
  'GET /landing-holds/:id': (of) => on(of.rows.holdId),
  'POST /landing-holds/:id/approve': (of) => on(of.rows.holdId, {}),
  'POST /landing-holds/:id/decline': (of) => on(of.rows.holdId),
  'POST /landing-holds/:id/extend': (of) => on(of.rows.holdId, {}),
  'POST /landing-holds/:id/merge-first': (of) => on(of.rows.holdId, { kind: 'PROJECT_LANDING', id: of.rows.candidateId }),
  'POST /landing-holds/:id/release': (of) => on(of.rows.holdId),

  // ── what a session asked its person for, and the copy of a secret one was given ──
  'GET /owner-requests/:id': (of) => on(of.rows.askRequestId),
  'POST /owner-requests/:id/done': (of) => on(of.rows.askRequestId, {}),
  'POST /owner-requests/:id/create-wiki': (of) => on(of.rows.askRequestId, {}),
  'POST /owner-requests/:id/apply-settings': (of) => on(of.rows.askRequestId, {}),
  'POST /owner-requests/:id/reopen-project': (of) => on(of.rows.askRequestId, {}),
  'POST /owner-requests/:id/apply-landing-policy': (of) => on(of.rows.askRequestId, {}),
  'POST /owner-requests/:id/git-identity': (of) => on(of.rows.askRequestId, { name: 'Census', email: 'census@tenant-isolation.invalid' }),
  'POST /owner-requests/:id/secret': (of) => on(of.rows.secretRequestId, { value: 'census' }),
  'POST /owner-requests/:id/secret/cancel': (of) => on(of.rows.secretRequestId),
  'POST /owner-requests/:id/secret/revoke': (of) => on(of.rows.secretRequestId),
  'POST /owner-requests/:id/decline': (of) => on(of.rows.askRequestId, {}),
  'POST /owner-requests/:id/confirm-public-preview': (of) => on(of.rows.askRequestId, {}),
  'POST /account-secrets/grants/:id/revoke': (of) => on(of.rows.secretGrantId),

  // ── the sandbox a session works in ──
  'GET /sandboxes/:id/history': (of) => on(of.rows.sandboxId),
  'POST /sandboxes/:id/wake': (of) => on(of.rows.sandboxId, {}),
  'POST /sandboxes/:id/expose': (of) => on(of.rows.sandboxId, { port: 8080 }),
  'POST /sandboxes/:id/unexpose': (of) => on(of.rows.sandboxId, { port: 8080 }),
  'POST /sandboxes/:id/extend': (of) => on(of.rows.sandboxId, { minutes: 30 }),
  'POST /sandboxes/:id/stop': (of) => on(of.rows.sandboxId),
  'DELETE /sandboxes/:id': (of) => on(of.rows.sandboxId),

  // ── a session's guests' own doors, which let in its guests and no member, its maker among them ──
  'GET /guest-sessions/:id': (of) => guestOf(of),
  'GET /guest-sessions/:id/events': (of) => guestOf(of),
  'GET /guest-sessions/:id/events/:seq': (of) => guestOf(of, { seq: String(of.eventSeq) }),
  'GET /guest-sessions/:id/stream': (of) => guestOf(of),
  'GET /guest-sessions/:id/attachments/:attachmentId': (of) => guestOf(of, { attachmentId: of.attachmentId }),
  'POST /guest-sessions/:id/attachments': (of) => ({ params: { id: of.sessionId }, file: { name: 'census.txt', type: 'text/plain', content: 'census' } }),
  'GET /guest-sessions/:id/turns': (of) => guestOf(of),
  'POST /guest-sessions/:id/turns': (of) => guestOf(of, {}, { message: 'from the census' }),
  'DELETE /guest-sessions/:id/turns/:turnId': (of) => guestOf(of, { turnId: of.turnId }),
  'POST /guest-sessions/:id/turns/:turnId/steer': (of) => guestOf(of, { turnId: of.turnId }),
  'POST /guest-sessions/:id/prompt-optimizations': (of) => guestOf(of, {}, { text: 'from the census' }),
  'POST /guest-sessions/:id/turns/:turnId/translation/retry': (of) => guestOf(of, { turnId: of.turnId }),
  'POST /guest-sessions/:id/turns/:turnId/translation/send-as-written': (of) => guestOf(of, { turnId: of.turnId }),
  'POST /guest-sessions/:id/leave': (of) => guestOf(of),

  // ── the same, by an agent ──
  'GET /runner/conditions/:id': (of) => on(of.rows.conditionId),
  'GET /runner/schedules/:id': (of) => on(of.scheduleId),
  'PATCH /runner/schedules/:id': (of) => on(of.scheduleId, { title: 'renamed by the census' }),
  'POST /runner/schedules/:id/pause': (of) => on(of.scheduleId),
  'POST /runner/schedules/:id/resume': (of) => on(of.scheduleId),
  'POST /runner/schedules/:id/run': (of) => on(of.scheduleId),
  'POST /runner/schedules/:id/end': (of) => on(of.scheduleId),
  'DELETE /runner/schedules/:id': (of) => on(of.scheduleId),
  'POST /runner/schedule-runs/:id/stop': (of) => on(of.rows.scheduleRunId),
  'GET /runner/owner-requests/:id': (of) => on(of.rows.askRequestId),
  'POST /runner/owner-requests/:id/withdraw': (of) => on(of.rows.askRequestId, {}),
  'POST /runner/projects/:id/criteria/:criterionId/confirmations': (of) => criterionOf(of, { evidence: 'the census' }),
  'POST /runner/projects/:id/criteria/:criterionId/confirmations/withdraw': (of) => criterionOf(of, { reason: 'the census' }),
  'POST /runner/projects/:id/criteria/:criterionId/checks': (of) => criterionOf(of),
  'POST /runner/projects/:id/landings/candidates': (of) => on(of.projectId, { taskIds: [of.projectTaskId], ownerBrief: 'the census' }),
  'POST /runner/projects/:id/landings/:candidateId/policy-gate/plan': (of) => candidateOf(of),
  'POST /runner/projects/:id/landings/:candidateId/policy-gate/verdict': (of) => candidateOf(of),
  'POST /runner/projects/:id/landings/:candidateId/policy-gate/amend': (of) => candidateOf(of),
  'POST /runner/projects/:id/landings/:candidateId/steps/:stepId/verifier-result': (of) =>
    ({ params: { id: of.projectId, candidateId: of.rows.candidateId, stepId: of.rows.planStepId }, body: {} }),
  'POST /runner/projects/:id/landings/:candidateId/hold/request': (of) => candidateOf(of),
  'POST /runner/landing-holds/:id/release': (of) => on(of.rows.holdId),
  'GET /runner/landings/:id': (of) => on(of.landingSessionId),
  'POST /runner/tasks/:taskId/owner-confirmation': (of) => ({ params: { taskId: of.taskId }, body: { decision: 'CONFIRM' } }),
  'POST /runner/sandboxes/:id/wake': (of) => on(of.rows.sandboxId, {}),
  'POST /runner/sandboxes/:id/expose': (of) => on(of.rows.sandboxId, { port: 8080 }),
  'POST /runner/sandboxes/:id/unexpose': (of) => on(of.rows.sandboxId, { port: 8080 }),
  'POST /runner/sandboxes/:id/extend': (of) => on(of.rows.sandboxId, { minutes: 30 }),
  'POST /runner/sandboxes/:id/stop': (of) => on(of.rows.sandboxId),
  'POST /runner/sandboxes/:id/seed/progress': (of) => on(of.rows.sandboxId),
  'POST /runner/sandboxes/:id/seed/end': (of) => on(of.rows.sandboxId, {}),
  'DELETE /runner/sandboxes/:id': (of) => on(of.rows.sandboxId),
  'GET /runner/workspaces/:workspaceId/sync-refs/:sessionId/:runId': (of) =>
    ({ params: { workspaceId: of.workspaceId, sessionId: of.sessionId, runId: of.subagentRunId } }),
  ...Object.fromEntries((['GET events', 'POST stop', 'POST fallback', 'POST rating', 'PATCH '] as const).map((route) => {
    const [method, end] = route.split(' ');
    return [`${method} /runner/sessions/:id/subagents/:runId${end && `/${end}`}`, (of: PrivateSet) =>
      ({ params: { id: of.sessionId, runId: of.subagentRunId }, ...(method !== 'GET' && { body: {} }) })];
  })),
  ...Object.fromEntries((['POST claim', 'POST events', 'POST fallback', 'PATCH '] as const).map((route) => {
    const [method, end] = route.split(' ');
    return [`${method} /runner/subagent-runs/:runId${end && `/${end}`}`, (of: PrivateSet) => ({ params: { runId: of.subagentRunId }, body: {} })];
  })),
};

type Ask = (ours: Tenant, theirs: PrivateSet) => TenantRequest;
/** On what the team shares, as its cross-account case asks, or with nothing in it when it takes nothing. */
const AS_IT_IS = null;
const inOurWorkspace: Ask = (ours) => ({ params: {}, query: { workspaceId: ours.workspaceId } });
const inTheirWiki: Ask = (_, theirs) => ({ params: { id: theirs.wikiSpaceId } });
const ofTheDoubted: Ask = (_, theirs) => ({ params: { id: theirs.doubtedEntryId } });
/** The week an instant is in, as Settings → Storage names one: by its Monday, in UTC. */
const weekOf = (at: Date) => new Date(at.getTime() - ((at.getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);

/**
 * The routes that answer a list, a search or a count of work without naming the work in it: that another member's is
 * private changes what they answer, and they say nothing of it.
 */
export const PRIVATE_ROW_LISTS: Readonly<Record<string, Ask | null>> = {
  // ── sessions ──
  'GET /sessions': AS_IT_IS,
  'GET /sessions/compact': AS_IT_IS,
  'GET /sessions/counts': AS_IT_IS,
  'GET /sessions/imported': inOurWorkspace,
  'GET /sessions/listing': inOurWorkspace,
  'GET /sessions/project-placement': (_, theirs) => ({ params: {}, query: { projectIds: theirs.projectId } }),
  'GET /sessions/search': () => ({ params: {}, query: { q: PRIVATE_WORD } }),
  'GET /sessions/:id/created-tasks': AS_IT_IS,
  'GET /sessions/:id/move-targets': AS_IT_IS,

  // ── tasks ──
  'GET /tasks': () => ({ params: {}, query: { q: PRIVATE_WORD } }),
  'GET /tasks/page': AS_IT_IS,
  'GET /tasks/counts': AS_IT_IS,
  'GET /tasks/active': AS_IT_IS,
  'GET /tasks/labels': AS_IT_IS,
  'GET /tasks/evidence-decisions/pending': (ours) => ({ params: {}, query: { decidingSessionId: ours.sessionId } }),
  'GET /tasks/model-routing/report': AS_IT_IS,
  'GET /tasks/model-routing/report/subagents': AS_IT_IS,
  'GET /providers/subagent-tiers': AS_IT_IS,
  'GET /tasks/:id': AS_IT_IS,
  'GET /tasks/:id/attribution': AS_IT_IS,
  'GET /tasks/:id/dependency-graph': (ours) => ({ params: { id: ours.taskId }, query: { direction: 'both' } }),
  'POST /tasks/:id/dependency-graph/expand': (ours) => ({ params: { id: ours.taskId }, body: {
    anchorTaskId: ours.dependencyTaskId, direction: 'dependents', knownTaskIds: [ours.taskId, ours.dependencyTaskId], loadedNeighborTaskIds: [],
    cursor: graphCursor(ours.userId, ours.taskId, ours.dependencyTaskId, 'dependents'),
  } }),

  // ── projects, schedules, watches ──
  'GET /projects': AS_IT_IS,
  'GET /projects/sidebar': AS_IT_IS,
  'GET /projects/:id/handoffs': AS_IT_IS,
  'GET /landing-holds': AS_IT_IS,
  'GET /schedules': AS_IT_IS,
  'GET /schedules/runs': AS_IT_IS,
  'GET /schedules/chat': AS_IT_IS,
  'GET /schedules/drafts': AS_IT_IS,
  'GET /schedule-requests': AS_IT_IS,
  'GET /watches': AS_IT_IS,
  'GET /watches/deliveries': AS_IT_IS,

  // ── what sessions asked for, sent, shared and ran in ──
  'GET /owner-requests': AS_IT_IS,
  'GET /account-secrets/grants': AS_IT_IS,
  'GET /share-links': AS_IT_IS,
  'POST /link-previews': (_, theirs) => ({ params: {}, body: { refs: [{ kind: 'session', id: theirs.sessionId }, { kind: 'task', id: theirs.taskId }, { kind: 'project', id: theirs.projectId }] } }),
  'GET /attachments/usage': AS_IT_IS,
  'GET /attachments/usage/weeks/:week/files': () => ({ params: { week: weekOf(new Date()) } }),
  'GET /sandboxes': AS_IT_IS,
  'GET /sandboxes/account': AS_IT_IS,
  'GET /sandboxes/account/page': AS_IT_IS,

  // ── the team's shared places, which say what is going on in them ──
  ...both('workspaces', 'agents', { 'GET /*': AS_IT_IS, 'GET /*/:id': AS_IT_IS }),
  'GET /runners': AS_IT_IS,
  'GET /runners/:id': (_, theirs) => ({ params: { id: theirs.stoppingRunnerId } }),
  'GET /runners/:id/claude-history': AS_IT_IS,
  ...both('drive', 'documents', {
    'GET /*/chats': AS_IT_IS,
    'GET /*/syncs': AS_IT_IS,
    'GET /*/syncs/:id': AS_IT_IS,
    'GET /*/activity': AS_IT_IS,
  }),
  'GET /wiki/search': (_, theirs) => ({ params: {}, query: { space: theirs.wikiSpaceId, status: 'proposed', q: PRIVATE_WORD } }),
  'GET /wiki/spaces': AS_IT_IS,
  'GET /wiki/spaces/:id': (_, theirs) => ({ params: { id: theirs.wikiSpaceId }, query: { include: 'usage' } }),
  'GET /wiki/review': AS_IT_IS,
  'GET /wiki/spaces/:id/chats': inTheirWiki,
  'GET /wiki/spaces/:id/entries': inTheirWiki,
  'GET /wiki/spaces/:id/topics/:slug': (_, theirs) => ({ params: { id: theirs.wikiSpaceId, slug: theirs.wikiTopicSlug } }),
  'GET /wiki/entries/:id': ofTheDoubted,

  // ── the same, by an agent ──
  'GET /runner/sessions': AS_IT_IS,
  'GET /runner/sessions/search': () => ({ params: {}, query: { q: PRIVATE_WORD } }),
  'GET /runner/tasks': AS_IT_IS,
  'GET /runner/tasks/page': AS_IT_IS,
  'GET /runner/tasks/labels': AS_IT_IS,
  'GET /runner/tasks/:id': AS_IT_IS,
  'GET /runner/tasks/:id/attribution': AS_IT_IS,
  'GET /runner/tasks/:id/dependency-graph': (ours) => ({ params: { id: ours.spare.taskId } }),
  'GET /runner/projects/:id/handoffs': AS_IT_IS,
  'GET /runner/schedules': AS_IT_IS,
  'GET /runner/watches': AS_IT_IS,
  'GET /runner/sandboxes': AS_IT_IS,
  'GET /runner/sandboxes/page': AS_IT_IS,
  'GET /runner/wiki/search': () => ({ params: {}, query: { q: 'doubted', includeChallenged: 'true' } }),
  'GET /runner/wiki/entries/:id': ofTheDoubted,
};

/** The other routes that read, and the others read by hand: why nobody's work is in what they answer. */
export const SHOWS_NO_WORK: ReadonlyArray<{ why: string; routes: readonly string[] }> = [
  {
    why: "how much waits on the person themselves in each of their accounts: another member's work waits on that member, private or shared (§5, §8.2)",
    routes: ['GET /accounts'],
  },
  {
    why: 'the cards that wait on the reader, who is shown what each asks and who asks, and nothing of a session that is private to somebody else (§7.3)',
    routes: ['GET /account/approvals'],
  },
  {
    why: "the person's own, the same whichever account they act in: their sign-in, tokens, devices, questions to the help center and invitations",
    routes: [
      'GET /users/me',
      'GET /users/me/avatar',
      'GET /auth/capabilities',
      'GET /access-tokens',
      'GET /access-tokens/device/:userCode',
      'GET /pat/self',
      'GET /free-model-trial',
      'GET /guest-sessions',
      'GET /help/ask/conversations',
      'GET /help/ask/:id',
      'GET /help/ask/:id/stuck',
      'GET /help/ask/:id/share',
      'PUT /help/ask/:id/share',
      'DELETE /help/ask/:id/share',
      'POST /help/ask/:id/messages',
      'POST /help/ask/:id/admin',
      'POST /help/ask/:id/stuck',
      'POST /help/ask/:id/checks',
      'POST /help/ask/:id/checks/:checkId/send',
      'POST /help/ask/:id/checks/:checkId/discard',
      'POST /help/ask/:id/actions/:actionId/approve',
      'POST /help/ask/:id/actions/:actionId/dismiss',
      'POST /help/ask/:id/feedback/:feedbackId',
      'POST /help/ask/:id/feedback/:feedbackId/updates/:updateId/read',
      'POST /help/ask/:id/feedback/:feedbackId/replies',
      'POST /help/ask/:id/replies/:replyId',
      'GET /help/ask/updates',
      'GET /runners/device/:userCode',
      'GET /runners/:id/teams',
      'GET /integrations/feishu/setup-sessions/:userCode',
      'GET /integrations/dingtalk/setup-sessions/:userCode',
    ],
  },
  {
    why: "the server's own, for whoever runs it: its settings, people, providers and amounts by account, none of which names a piece of work",
    routes: [
      'GET /metrics',
      'GET /push/web-config',
      'GET /admin/integrations/feishu',
      'GET /admin/integrations/github',
      'GET /admin/help-feedback',
      'GET /admin/dispatch-pause',
      'GET /admin/providers',
      'GET /admin/model-tiers',
      'GET /admin/model-tiers/:id/history',
      'GET /admin/sign-in/google',
      'GET /admin/sign-in/email',
      'GET /admin/email',
      'GET /admin/teams',
      'GET /admin/users',
      'GET /admin/users/:id/avatar',
      'GET /admin/users/:id/access-tokens',
      'GET /admin/users/:id/cloud-runner-size',
      'PUT /admin/users/:id/cloud-runner-size',
      'DELETE /admin/users/:id/cloud-runner-size',
      'GET /admin/wiki/users/:id/spaces',
      'GET /admin/sandboxes',
      'GET /admin/sandboxes/previews',
      'POST /admin/sandboxes/previews/:id/revoke',
      'POST /admin/sandboxes/accounts/:userId/previews/revoke',
      'GET /admin/services',
      'GET /admin/services/routes',
      'GET /admin/services/domains',
      'DELETE /admin/services/:id/domain',
      'POST /admin/services/routes/:id/revoke',
      'POST /admin/services/routes/:id/allow',
      'GET /admin/integrations/dingtalk',
      'GET /admin/sandboxes/usage',
      'GET /admin/sandboxes/usage/:userId',
      'GET /admin/accounts/billing',
      'GET /admin/accounts/:id/billing/entries',
      'POST /admin/managed-runners/:id/volume-switch',
    ],
  },
  {
    why: "reports people sent to the server's administrators from their own Asks: a task made of one, and a session started from one or that wrote an update on it, are named by title to the administrator whose they are, and to the others only by who has it",
    routes: ['GET /admin/user-feedback', 'GET /admin/user-feedback/:id', 'GET /admin/user-feedback/:id/images/:attachmentId'],
  },
  {
    why: 'its decisions are asked for elsewhere now: it answers an empty list to everybody',
    routes: ['GET /outcomes/inbox'],
  },
  {
    why: "the team's providers, keys, secrets and connections (§7.3), and how much of a shared allowance is used, as amounts",
    routes: [
      'GET /providers',
      'GET /providers/presets',
      'PATCH /providers/builtin/:engine/model-tier',
      'GET /providers/mine',
      'GET /providers/mine/:id/key',
      'GET /providers/mine/:id/balance',
      'GET /providers/mine/:id/usage',
      'GET /providers/pools',
      'GET /providers/pools/:id',
      'GET /providers/pools/:id/codex-login',
      'GET /providers/shared-pools',
      'GET /providers/shared-pools/:id',
      'GET /account-health',
      'POST /account-health/:id/check',
      'GET /account-secrets',
      'PUT /account-secrets/:id',
      'DELETE /account-secrets/:id',
      'GET /integrations/feishu',
      'GET /integrations/dingtalk',
      'GET /integrations/feishu/chats',
      'GET /integrations/dingtalk/chats',
      'GET /integrations/github',
      'GET /integrations/github/start',
      'GET /integrations/github/repos',
      'GET /integrations/github/repos/:id/branches',
      'GET /managed-runner',
      'GET /sandboxes/usage',
      'GET /services/usage',
      'GET /account/usage',
      'GET /account/billing',
      'GET /account/billing/entries',
    ],
  },
  {
    why: "the team's changes, for its admins: work is named by its title only while everybody in the team reads it (accounts/team-audit.ts, team-audit.pg.spec.ts)",
    routes: ['GET /account/audit-log'],
  },
  {
    why: "a person's own invitations to teams and what they asked of one: a team's name and who invited them, no work (docs/team-onboarding-design.md §4)",
    routes: ['GET /accounts/invites', 'POST /accounts/invites/:id/accept', 'DELETE /accounts/join/:id'],
  },
  {
    why: 'task lists are gone: answered before the routes, alike to everybody, as none or as removed (common/task-lists-removed.ts)',
    routes: ['GET /task-lists', 'GET /task-lists/:id', 'GET /task-lists/:id/revisions', 'GET /runner/task-lists', 'GET /runner/task-lists/:id'],
  },
  {
    why: "the team's workspaces, runners, members and labels (§7.3), without what runs in them",
    routes: [
      'GET /account/members',
      'GET /account/visibility-default',
      'GET /account/push-as-me',
      'GET /account/move-requests',
      'GET /account/join-link',
      'GET /account/join-requests',
      'GET /owner-requests/account-settings',
      'POST /owner-requests/:id/apply-account-settings',
      'POST /account/work/task/:id/move-in',
      'GET /account/pools/:id/move-in',
      'POST /account/pools/:id/move-in',
      'POST /account/move-requests/:id/approve',
      'POST /account/move-requests/:id/decline',
      'PATCH /account/members/:userId/visibility-default',
      'GET /session-tags',
      'GET /session-folders',
      ...Object.keys(both('workspaces', 'agents', {
        'GET /*/:id/permission-rules': true,
        'GET /*/:id/main-checkout': true,
        'POST /*/:id/main-checkout/actions': true,
        'POST /*/:id/main-checkout/actions/:requestId/cancel': true,
      })),
      'GET /workspaces/:id/machines',
      'POST /workspaces/:id/resolve-machine',
      'GET /runners/enrollment-tokens',
      'GET /runners/added',
      'GET /runners/:id/resources',
      'PUT /runners/:id/assignee',
      'GET /runners/:id/login',
      'GET /runners/:id/install',
      'GET /runners/:id/dir-probe',
      'GET /runners/:id/codex-rate-limit-reset',
      'GET /runners/:id/codex-rate-limit-reset/:operationId',
      'GET /runners/:id/browser',
      'POST /runners/:id/browser/sign-in',
      'POST /runners/:id/browser/clear',
      'GET /runners/:id/managed',
      'POST /runners/:id/managed/wake',
      'POST /runners/:id/managed/sleep',
      'POST /runners/:id/managed/retry',
      'POST /runners/:id/managed/update-now',
      'POST /runners/:id/managed/delete',
    ],
  },
  {
    why: "the team's machines, hosted services and previews (§7.3): shared resources, not anybody's private work",
    routes: [
      'GET /runners/:id/worktree-reclaim',
      'GET /services',
      'GET /services/:id',
      'GET /services/:id/logs',
      'POST /services/:id/deploy',
      'PUT /services/:id/components/:component/environment',
      'POST /services/:id/rollback',
      'GET /services/:id/backups',
      'POST /services/:id/restore',
      'POST /services/:id/restart',
      'POST /services/:id/disk',
      'POST /services/:id/stop',
      'POST /services/:id/start',
      'DELETE /services/:id',
      'POST /services/:id/visibility',
      'GET /services/:id/secrets',
      'PUT /services/:id/secrets/:name',
      'DELETE /services/:id/secrets/:name',
      'POST /services/:id/domain',
      'DELETE /services/:id/domain',
      'POST /services/:id/domain/check',
      'POST /services/:id/domain/retry',
      'POST /services/:id/domain/variables',
      'GET /runner/runners/:id/worktree-reclaim',
      'GET /runner/services',
      'GET /runner/services/:id',
      'GET /runner/services/:id/logs',
      'POST /runner/services/:id/deploy',
      'POST /runner/services/:id/rollback',
      'POST /runner/services/:id/restart',
      'POST /runner/services/:id/disk',
      'POST /runner/services/:id/stop',
      'POST /runner/services/:id/start',
      'DELETE /runner/services/:id',
      'POST /runner/services/:id/secret-requests',
      'POST /runner/services/:id/domain',
      'DELETE /runner/services/:id/domain',
      'POST /runner/services/:id/domain/check',
      'POST /runner/services/:id/domain/retry',
    ],
  },
  {
    why: "the team's Files (§7.3): a file says by its id alone which session wrote it last",
    routes: [
      ...Object.keys(both('drive', 'documents', {
        'GET /*/usage': true,
        'GET /*/entries': true,
        'GET /*/entries/:id': true,
        'GET /*/entries/:id/content': true,
        'GET /*/entries/:id/versions': true,
        'POST /*/entries/:id/download-link': true,
        'GET /*/versions/:id/content': true,
        'GET /*/search': true,
        'GET /*/resolve': true,
        'GET /*/changes': true,
        'GET /*/trash': true,
        'GET /*/trash/groups/:id': true,
        'GET /*/uploads/:id': true,
      })),
      // Read by hand under this prefix only, and sent under the other (tenant-isolation-cases.ts).
      'DELETE /documents/entries/:id',
      'DELETE /documents/versions/:id',
      'POST /documents/trash/groups/:id/restore',
      'POST /documents/trash/groups/:id/items/:entryId/restore',
      'DELETE /documents/trash/groups/:id',
      'POST /documents/uploads/:id/complete',
      'DELETE /documents/uploads/:id',
    ],
  },
  {
    why: "the team's wiki (§7.3): made of what everybody in the team sees, and of what they accepted",
    routes: [
      'GET /wiki/trash',
      'GET /wiki/system-model',
      'GET /wiki/spaces/:id/workspaces',
      'GET /wiki/spaces/:id/timeline',
      'GET /wiki/spaces/:id/articles',
      'GET /wiki/spaces/:id/article-index',
      'GET /wiki/spaces/:id/articles/:slug',
      'GET /wiki/spaces/:id/articles/:slug/:part',
      'GET /wiki/spaces/:id/health',
      'GET /wiki/spaces/:id/plan',
      'GET /wiki/spaces/:id/plan/versions',
      'GET /wiki/spaces/:id/plan/versions/:version',
      'GET /wiki/spaces/:id/docs',
      'GET /wiki/spaces/:id/doc-index',
      'GET /wiki/spaces/:id/docs/:slug',
      'GET /wiki/spaces/:id/docs/:slug/sections/:key/versions',
      'GET /wiki/spaces/:id/doc-changes',
      'GET /wiki/spaces/:id/jobs',
      'GET /wiki/spaces/:id/share',
    ],
  },

  // ── past the runner gate ──
  {
    why: "the team's, or the machine's own: its workspaces, runners, providers, tokens and settings",
    routes: [
      'GET /runner/workspaces',
      'GET /runner/agents',
      'GET /runner/runners',
      'GET /runner/runners/:id/engine-install',
      'GET /runner/workspaces/:id/machines',
      'POST /runner/workspaces/:id/machines',
      'PATCH /runner/workspaces/:id/machines/:machineId',
      'DELETE /runner/workspaces/:id/machines/:machineId',
      'GET /runner/browser',
      'GET /runner/release',
      'GET /runner/providers',
      'GET /runner/model-tiers',
      'GET /runner/service-tokens',
      'GET /runner/settings',
      'GET /runner/billing',
    ],
  },
  {
    why: "the team's Files (§7.3): a file says by its id alone which session wrote it last",
    routes: Object.keys(both('drive', 'documents', {
      'GET /runner/*/usage': true,
      'GET /runner/*/list': true,
      'GET /runner/*/stat': true,
      'GET /runner/*/manifest': true,
      'GET /runner/*/changes': true,
      'GET /runner/*/chunks/:sha256': true,
      'GET /runner/*/commits/:commitId': true,
      'GET /runner/*/stagings/:id/chunks/:idx': true,
    })),
  },
  {
    why: "the team's wiki (§7.3), and what its own upkeep is given to read",
    routes: [
      'GET /runner/wiki/read',
      'GET /runner/wiki/spaces/:id/import',
      'GET /runner/wiki/spaces/:id/import-jobs/:jobId',
      'GET /runner/wiki/spaces/:id/verifications',
    ],
  },
  {
    why: "answers an Ask's own session about the account of the person who asked, and nobody else (help/help-ask-reads.ts)",
    routes: ['GET /runner/help-ask/:read'],
  },
  {
    why: 'the files of the one session or task it is asked about, which its query names',
    routes: ['GET /runner/files'],
  },
];

/** The routes the door leaves to a rule of their own (`@HiddenWork`, work-visibility.interceptor.ts), or takes hidden work out of the request on. */
export const LEFT_TO_THE_ROUTE: readonly string[] = [
  'POST /owner-requests/:id/apply-account-settings',
  'GET /sessions/project-placement',
  'POST /link-previews',
  ...Object.keys(PRIVATE_ROW_CASES).filter((route) => route.includes(' /guest-sessions/')),
  'GET /guest-sessions',
  ...Object.keys(both('drive', 'documents', { 'POST /runner/*/syncs': true, 'PATCH /runner/*/syncs/:id': true })),
  ...Object.keys(PRIVATE_ROW_CASES).filter((route) => /\/(subagents|subagent-runs|sync-refs)\//.test(route)),
  'POST /runner/sessions/:id/subagents',
  'POST /runner/sessions/:id/workflows',
  'PATCH /runner/sessions/:id/workflows/:workflowRunId',
];

/** One line of the rosters above. */
export type PrivateRowLine = readonly [route: string, how: 'CASE' | 'LIST' | 'NONE'];

export const PRIVATE_ROW_ROSTER: readonly PrivateRowLine[] = [
  ...Object.keys(PRIVATE_ROW_CASES).map((route) => [route, 'CASE'] as const),
  ...Object.keys(PRIVATE_ROW_LISTS).map((route) => [route, 'LIST'] as const),
  ...SHOWS_NO_WORK.flatMap(({ routes }) => routes.map((route) => [route, 'NONE'] as const)),
];

const POST_READS = new Set(VIEWER_POST_READS.flatMap(({ routes }) => routes));
/** The cross-account case of a route behind either door, the first half's or the second's. */
const caseOf = (route: string) => (TENANT_ISOLATION_CASES[route] ?? RUNNER_ISOLATION_CASES[route])?.request as ((of: never, mine: never) => TenantRequest) | undefined;
/** Whether a route has its private-row case from its cross-account one. */
export const namesWork = (route: string): boolean => {
  const request = caseOf(route);
  return request !== undefined && workNamedBy(request).length > 0;
};
/** Whether a route reads and writes nothing. */
export const reads = (route: string): boolean => route.startsWith('GET ') || POST_READS.has(route);

/**
 * What is wrong with a roster for these routes: one that reads, or that is read by hand, and says nothing of private
 * work; a line for a route that has its case already, or that is none of them; a route with two lines.
 */
export function privateRowFaults(roster: readonly PrivateRowLine[], routes: readonly string[]): string[] {
  const mounted = new Set(routes);
  const lines = new Map(roster);
  // A stream of an account is held to end, or to go on without the work, in private-work.pg.spec.ts.
  const decides = (route: string) => !ACCOUNT_STREAMS.includes(route) && !namesWork(route)
    && (reads(route) || (route.includes(':') && caseOf(route) === undefined));
  return [
    ...routes.filter((route) => decides(route) && !lines.has(route))
      .map((route) => `${route}: no private-row case: say in private-work-cases.ts what it is asked that names private work, that it lists or counts work, or why nobody's work is in its answer`),
    ...roster.filter(([route]) => !mounted.has(route)).map(([route]) => `${route}: no route behind either door`),
    ...roster.filter(([route, how]) => mounted.has(route) && how !== 'LIST' && !decides(route)).map(([route]) => `${route}: its line decides nothing: it has its case already, or it only writes`),
    ...roster.filter(([route], at) => roster.findIndex(([other]) => other === route) !== at).map(([route]) => `${route}: listed twice`),
  ];
}

export type RunnerPrivateSet = RunnerTenant & PrivateSet;
